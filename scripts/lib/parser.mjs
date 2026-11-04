/**
 * Reusable Markdown + frontmatter parsing for the content pipeline.
 *
 * Provides typed file/frontmatter failures, deterministic line-ending
 * normalization, and extraction of legacy digest metadata.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { EncodingError, FileReadError, FrontmatterParseError } from './errors.mjs';
import { parseFrontmatter, parseFrontmatterStrict } from './slug.mjs';
import { safeJoin } from './paths.mjs';
import {
  DIGEST_HEADLINE_RE,
  DIGEST_MARKER,
  DIGEST_SOURCE_RE,
  IMAGE_RE,
  LINK_RE,
  WRAPPER_RE,
  classifyLink,
  extractTitle,
} from '../content-audit.mjs';

export { parseFrontmatter, parseFrontmatterStrict };

/** Read a UTF-8 Markdown file with a typed FileReadError on any failure. */
export function readMarkdownFile(filePath) {
  let buffer;
  try {
    buffer = fs.readFileSync(filePath);
  } catch (cause) {
    throw new FileReadError(`Unable to read file: ${filePath}`, { path: filePath, cause });
  }
  const bom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bom ? buffer.subarray(3) : buffer);
  } catch (cause) {
    const spot = locateInvalidUtf8(bom ? buffer.subarray(3) : buffer);
    const at = spot ? `:${spot.line}:${spot.column}` : '';
    throw new EncodingError(`Invalid UTF-8 encoding${at}: ${filePath}`, { path: filePath, line: spot?.line ?? null, cause });
  }
  const text = buffer.toString('utf8').replace(/^\uFEFF/u, '');
  return {
    path: filePath,
    text,
    buffer,
    bom,
    lineEndings: detectLineEndings(text),
    sha256: sha256(buffer),
  };
}

/** Locate the first invalid UTF-8 byte sequence and its 1-based line/column. */
export function locateInvalidUtf8(buffer) {
  let line = 1;
  let column = 1;
  for (let i = 0; i < buffer.length;) {
    const byte = buffer[i];
    if (byte < 0x80) {
      if (byte === 0x0a) {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
      i += 1;
      continue;
    }
    let width = 0;
    let min = 0x80;
    let max = 0xbf;
    if (byte >= 0xc2 && byte <= 0xdf) {
      width = 2;
    } else if (byte >= 0xe0 && byte <= 0xef) {
      width = 3;
      if (byte === 0xe0) min = 0xa0;
      if (byte === 0xed) max = 0x9f;
    } else if (byte >= 0xf0 && byte <= 0xf4) {
      width = 4;
      if (byte === 0xf0) min = 0x90;
      if (byte === 0xf4) max = 0x8f;
    }
    if (width === 0 || i + width > buffer.length) {
      return { line, column, offset: i, byte };
    }
    let valid = true;
    for (let j = 1; j < width; j += 1) {
      const next = buffer[i + j];
      const low = j === 1 ? min : 0x80;
      const high = j === 1 ? max : 0xbf;
      if (next < low || next > high) {
        valid = false;
        break;
      }
    }
    if (!valid) {
      return { line, column, offset: i, byte };
    }
    i += width;
    column += 1;
  }
  return null;
}

/** Read a Markdown article relative to root via safe path joining. */
export function readArticle(rootDir, relativePath) {
  const fullPath = safeJoin(rootDir, relativePath);
  return { ...readMarkdownFile(fullPath), relativePath };
}

/** Classify CRLF / LF / MIXED line endings. */
export function detectLineEndings(text) {
  const crlf = (text.match(/\r\n/gu) ?? []).length;
  const lf = (text.match(/\n/gu) ?? []).length - crlf;
  if (crlf > 0 && lf > 0) return 'MIXED';
  if (crlf > 0) return 'CRLF';
  return 'LF';
}

/** Normalize line endings to LF and strip a leading BOM. */
export function normalizeMarkdown(text) {
  if (typeof text !== 'string') {
    throw new TypeError('normalizeMarkdown expects a string');
  }
  return text.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n');
}

/** Compute the lowercase hex SHA-256 digest of a UTF-8 payload. */
export function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Parse a Markdown document into frontmatter, body, and derived metrics.
 * Frontmatter errors include the source path when provided.
 */
export function parseMarkdownDocument(text, { path = null, required = [], strict = {} } = {}) {
  const normalized = normalizeMarkdown(text);
  let parsed;
  try {
    parsed = Object.keys(strict).length > 0
      ? parseFrontmatterStrict(normalized, strict, { path })
      : parseFrontmatter(normalized, { path, required });
  } catch (error) {
    if (error instanceof FrontmatterParseError) throw error;
    throw new FrontmatterParseError(error.message, { path, cause: error });
  }
  const { frontmatter, body, fieldLines } = parsed;
  const lines = body.split('\n');
  const digest = parseDigest(body);
  const imageUrls = [...new Set([...body.matchAll(IMAGE_RE)].map((match) => match[2]))];
  const urls = [...new Set(body.match(LINK_RE) ?? [])].map(classifyLink);
  const linkCounts = { image: 0, reference: 0, promotional: 0, invalid: 0 };
  for (const link of urls) linkCounts[link.kind] += 1;
  const digestIndex = lines.findIndex((line) => line.includes(DIGEST_MARKER));
  return {
    path,
    frontmatter,
    fieldLines: fieldLines ?? {},
    body,
    title: frontmatter?.title ?? extractTitle(body),
    lineEndings: detectLineEndings(text),
    lineCount: lines.length - (body.endsWith('\n') ? 1 : 0),
    sha256: sha256(text),
    bodySha256: sha256(body),
    imageUrls,
    linkCounts,
    linkHosts: [...new Set(urls.map((link) => link.host))].sort(),
    digest: {
      present: digest.present,
      itemCount: digest.itemCount,
      categories: digest.categories,
      repeatedHeadlines: digest.repeatedHeadlines,
      sources: digest.sources,
    },
    digestStartLine: digestIndex + 1,
  };
}

/** Parse the "AI Builders Digest" headline/source pairs from a Markdown body. */
export function parseDigest(text) {
  if (typeof text !== 'string') {
    throw new TypeError('parseDigest expects a string');
  }
  const lines = normalizeMarkdown(text).split('\n');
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
    headlines.push(head[2].trim());
    categories[category] = (categories[category] ?? 0) + 1;
    const next = (lines[i + 1] ?? '').trim();
    const source = DIGEST_SOURCE_RE.exec(next);
    sources.push(source ? source[1] : null);
  }
  return {
    present: true,
    itemCount: headlines.length,
    categories,
    repeatedHeadlines: headlines.length - new Set(headlines).size,
    sources,
  };
}

export { WRAPPER_RE };
