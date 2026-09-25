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
