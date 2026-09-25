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

