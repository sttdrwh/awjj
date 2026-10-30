/**
 * Reusable Markdown + frontmatter parsing for the content pipeline.
 *
 * Provides typed file/frontmatter failures, deterministic line-ending
 * normalization, and extraction of legacy digest metadata.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { FileReadError, FrontmatterParseError } from './errors.mjs';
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
    throw new FileReadError(`Invalid UTF-8 encoding: ${filePath}`, { path: filePath, cause });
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
