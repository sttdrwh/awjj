#!/usr/bin/env node
/**
 * Zero-dependency content baseline & convention auditor.
 *
 * Commands:
 *   inventory [--refresh]   Write (or verify) content/inventory.json
 *   validate   [--refresh]  Verify filename/metadata conventions against the baseline
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = '1.0.0';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const INVENTORY_PATH = path.join(ROOT, 'content', 'inventory.json');

export const FILENAME_RE = /^(\d{4})([^：]+)：(.+)-([^.-]+)\.md$/u;
export const LINK_RE = /https?:\/\/[^\s\)\]】〉]+/gu;
export const IMAGE_RE = /!\[([^\]]*)\]\(([^)]+)\)/gu;
export const DIGEST_HEADLINE_RE = /^\[([^\]]+)\]\s+(.+)$/u;
export const DIGEST_SOURCE_RE = /^\|\s*来源：\s*(https?:\/\/\S+)\s*$/u;
export const WRAPPER_RE = /^【网:\s*[^】]+】/u;

export const DIGEST_MARKER = '📰 AI Builders Digest・今日热点快报';
export const PROMO_MARKER = '✅【稳台购彩】赔率【最高】';

/** Parse a legacy filename into canonical metadata fields. */
export function parseFilename(filename) {
  const base = path.basename(filename);
  const match = FILENAME_RE.exec(base);
  if (!match) return null;
  const [, year, tag, slug, column] = match;
  return {
    id: `${year}-${tag}-${slug}`,
    year,
    tag,
    slug,
    column,
    filename: base,
  };
}

/** Detect UTF-8 encoding and BOM; returns null for invalid UTF-8 payloads. */
export function detectEncoding(buffer) {
  const bom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  let valid;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bom ? buffer.subarray(3) : buffer);
    valid = true;
  } catch {
    valid = false;
  }
  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError('detectEncoding expects a Buffer');
  }
  return { encoding: valid ? 'utf-8' : 'unknown', bom, valid };
}

/** Classify CRLF / LF / MIXED line endings. */
export function detectLineEndings(text) {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  if (crlf > 0 && lf > 0) return 'MIXED';
  if (crlf > 0) return 'CRLF';
  return 'LF';
}

/** Extract the document headline from the first line, dropping promo wrappers. */
export function extractTitle(text) {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  return first.replace(WRAPPER_RE, '').replace(/【网:\s*[^】]+】\s*$/u, '').trim();
}

/** Extract all HTTP(S) URLs and classify them by host and path role. */
export function classifyLink(url) {
  if (typeof url !== 'string' || url.trim() === '') {
    return { url: String(url), host: '', kind: 'invalid' };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { url, host: '', kind: 'invalid' };
  }
  const host = parsed.hostname;
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { url, host, kind: 'invalid' };
  }
  if (host === 'i.postimg.cc') return { url, host, kind: 'image' };
  if (host === 'github.com' && /^\/(commit|blob)\//u.test(parsed.pathname)) {
    return { url, host, kind: 'reference' };
  }
  return { url, host, kind: 'promotional' };
}

export function extractLinks(text) {
  if (typeof text !== 'string') {
    throw new TypeError('extractLinks expects a string');
  }
  const links = [...new Set(text.match(LINK_RE) ?? [])].map(classifyLink);
  const counts = { image: 0, reference: 0, promotional: 0, invalid: 0 };
  for (const link of links) counts[link.kind] += 1;
  return { counts, hosts: [...new Set(links.map((l) => l.host))].sort(), links };
}

/** Parse the "AI Builders Digest" headline/source pairs. */
export function parseDigest(text) {
  if (typeof text !== 'string') {
    throw new TypeError('parseDigest expects a string');
  }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.includes(DIGEST_MARKER));
  const categories = {};
  const headlines = [];
  const sources = [];
  if (start === -1) {
    return { present: false, itemCount: 0, categories, repeatedHeadlines: 0, sources };
  }
  for (let i = start + 1; i < lines.length; i += 1) {
    const head = DIGEST_HEADLINE_RE.exec(lines[i].trim());
    if (!head) continue;
    const category = head[1].trim();
    const headline = head[2].trim();
    categories[category] = (categories[category] ?? 0) + 1;
    headlines.push(headline);
    const next = (lines[i + 1] ?? '').trim();
    const source = DIGEST_SOURCE_RE.exec(next);
    sources.push(source ? source[1] : null);
  }
  const unique = new Set(headlines);
  return {
    present: true,
    itemCount: headlines.length,
    categories,
    repeatedHeadlines: headlines.length - unique.size,
    sources,
  };
}

/** Compute lines shared verbatim by every document, plus salient duplicate counts. */
export function findDuplicatePatterns(documents) {
  if (!Array.isArray(documents)) {
    throw new TypeError('findDuplicatePatterns expects an array of analyzed documents');
  }
  if (documents.length === 0) {
    return { commonLineCount: 0, commonPromoBlockSha256: null, sharedImageUrls: [] };
  }
  const sets = documents.map((doc) => {
    if (!Array.isArray(doc.lines)) {
      throw new TypeError('Each analyzed document must provide a lines array');
    }
    return new Set(doc.lines);
  });
  const commonLines = [...sets[0]].filter((line) => line.trim() !== '' && sets.every((s) => s.has(line)));
  const promoBlocks = documents.map((doc) => doc.promoBlockSha256);
  const sharedPromo = promoBlocks.every((hash) => hash === promoBlocks[0]) ? promoBlocks[0] : null;
  const imageSets = documents.map((doc) => new Set(doc.imageUrls));
  const sharedImages = [...imageSets[0]].filter((url) => imageSets.every((s) => s.has(url))).sort();
  return {
    commonLineCount: commonLines.length,
    commonPromoBlockSha256: sharedPromo,
    sharedImageUrls: sharedImages,
  };
}

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Analyze one UTF-8 Markdown document into a canonical metadata record. */
export const BASELINE_EXPECTATIONS = Object.freeze({
  digestItems: 200,
  digestCommitRefs: 100,
  digestBlobRefs: 100,
  imageLinks: 6,
  linkHosts: ['github.com', 'i.postimg.cc', 'www.hf266.vip'],
  column: '曼波专栏',
  year: '2026',
});

export function analyzeDocument(filename, buffer) {
  if (typeof filename !== 'string' || !filename.endsWith('.md')) {
    throw new TypeError('analyzeDocument expects a .md filename');
  }
  const meta = parseFilename(filename);
  const enc = detectEncoding(buffer);
  if (!enc.valid) {
    throw new Error(`Invalid UTF-8 encoding: ${filename}`);
  }
  const text = buffer.toString('utf8');
  const lines = text.split(/\r?\n/);
  const digestIndex = lines.findIndex((line) => line.includes(DIGEST_MARKER));
  const promoIndex = lines.findIndex((line) => line.includes(PROMO_MARKER));
  const promoEnd = digestIndex === -1 ? lines.length : digestIndex;
  const promoBlock = lines.slice(0, promoEnd).join('\n');
  const images = [...text.matchAll(IMAGE_RE)].map((m) => m[2]);
  const links = extractLinks(text);
  const digest = parseDigest(text);
  const anomalies = [];
  if (!meta) anomalies.push('filename-convention');
  if (enc.bom) anomalies.push('utf8-bom');
  if (detectLineEndings(text) !== 'LF') anomalies.push('non-lf-line-endings');
  if (!digest.present) anomalies.push('missing-digest');
  if (digest.itemCount !== BASELINE_EXPECTATIONS.digestItems) anomalies.push('digest-item-count');
  if (digest.sources.some((s) => s === null)) anomalies.push('digest-missing-source');
  const commitRefs = links.links.filter((l) => l.kind === 'reference' && l.url.includes('/commit/')).length;
  const blobRefs = links.links.filter((l) => l.kind === 'reference' && l.url.includes('/blob/main/')).length;
  if (commitRefs !== BASELINE_EXPECTATIONS.digestCommitRefs) anomalies.push('digest-commit-ref-count');
  if (blobRefs !== BASELINE_EXPECTATIONS.digestBlobRefs) anomalies.push('digest-blob-ref-count');
  if (links.counts.image !== BASELINE_EXPECTATIONS.imageLinks) anomalies.push('image-link-count');
  if (links.counts.promotional !== 1) anomalies.push('promotional-link-count');
  if (links.counts.invalid > 0) anomalies.push('invalid-link');
  if (links.hosts.join(',') !== BASELINE_EXPECTATIONS.linkHosts.join(',')) anomalies.push('unexpected-link-hosts');

  return {
    ...(meta ?? { id: filename, year: null, tag: null, slug: null, column: null, filename }),
    title: extractTitle(text),
    bytes: buffer.length,
    lines: lines.length - (text.endsWith('\r\n') || text.endsWith('\n') ? 1 : 0),
    sha256: sha256(buffer),
    encoding: enc.encoding,
    bom: enc.bom,
    lineEndings: detectLineEndings(text),
    hasDigest: digest.present,
    promoBlockSha256: sha256(promoBlock),
    promoStartLine: promoIndex + 1,
    digestStartLine: digestIndex + 1,
    imageUrls: [...new Set(images)],
    linkCounts: links.counts,
    linkHosts: links.hosts,
    digest: {
      present: digest.present,
      itemCount: digest.itemCount,
      commitRefs,
      blobRefs,
      categories: digest.categories,
      repeatedHeadlines: digest.repeatedHeadlines,
    },
    anomalies,
    // Internal field stripped before JSON serialization.
    lines,
  };
}

/** Build the full baseline inventory for Markdown files in a directory. */
export function buildInventory(rootDir = ROOT, generatedAt = '2026-10-23') {
  const filenames = fs.readdirSync(rootDir)
    .filter((name) => name.endsWith('.md'))
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const analyzed = filenames.map((name) => analyzeDocument(name, fs.readFileSync(path.join(rootDir, name))));
  const duplicates = findDuplicatePatterns(analyzed);
  const documents = analyzed.map(({ lines: _lines, ...record }) => record);
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    baseline: {
      documentCount: documents.length,
      root: '.',
      encoding: 'utf-8',
      lineEndings: 'CRLF',
      ...duplicates,
    },
    documents,
  };
}

/** Validate documents against the baseline inventory (or return fresh records with --refresh). */
export function validateDocuments(rootDir = ROOT, baseline = null) {
  const current = buildInventory(rootDir, baseline?.generatedAt ?? '2026-10-23');
  const errors = [];
  if (baseline) {
    if (current.documents.length !== baseline.documents.length) {
      errors.push(`Document count drift: expected ${baseline.documents.length}, found ${current.documents.length}`);
    }
    const byFile = new Map(baseline.documents.map((doc) => [doc.filename, doc]));
    for (const doc of current.documents) {
      const expected = byFile.get(doc.filename);
      if (!expected) {
        errors.push(`Unexpected document: ${doc.filename}`);
        continue;
      }
      if (doc.sha256 !== expected.sha256) errors.push(`Checksum drift: ${doc.filename}`);
      if (doc.title !== expected.title) errors.push(`Title drift: ${doc.filename}`);
      if (doc.linkCounts.reference !== expected.linkCounts.reference) {
        errors.push(`Reference link count drift: ${doc.filename}`);
      }
    }
  }
  for (const doc of current.documents) {
    if (doc.anomalies.length > 0) {
      errors.push(`${doc.filename}: ${doc.anomalies.join(', ')}`);
    }
  }
  return { current, errors };
}

function main() {
  const [command = 'validate', ...args] = process.argv.slice(2);
  const refresh = args.includes('--refresh');
  if (!['inventory', 'validate'].includes(command)) {
    console.error(`Unknown command: ${command}. Use "inventory" or "validate".`);
    process.exitCode = 2;
    return;
  }
  const baseline = refresh || !fs.existsSync(INVENTORY_PATH)
    ? null
    : JSON.parse(fs.readFileSync(INVENTORY_PATH, 'utf8'));
  const { current, errors } = validateDocuments(ROOT, baseline);
  if (command === 'inventory') {
    if (baseline && errors.length > 0) {
      console.error('Baseline drift detected; use --refresh to regenerate:');
      for (const error of errors) console.error(`  - ${error}`);
      process.exitCode = 1;
      return;
    }
    if (!baseline || refresh) {
      fs.mkdirSync(path.dirname(INVENTORY_PATH), { recursive: true });
      fs.writeFileSync(INVENTORY_PATH, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
      console.log(`Wrote baseline inventory: ${current.documents.length} documents`);
    } else {
      console.log(`Baseline inventory matches: ${current.documents.length} documents`);
    }
    return;
  }
  if (errors.length > 0) {
    console.error('Validation failed:');
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Validation passed: ${current.documents.length} documents, ${current.baseline.commonLineCount} shared lines`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
