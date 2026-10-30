/**
 * Article index construction and deterministic JSON serialization.
 *
 * Reads migrated Markdown articles with frontmatter, normalizes categories,
 * and produces a reproducible index document with stable ordering.
 */
import fs from 'node:fs';
import path from 'node:path';
import { IndexSerializationError } from './errors.mjs';
import { normalizeCategory, normalizeCategories } from './slug.mjs';
import { normalizePath, safeJoin } from './paths.mjs';
import { parseMarkdownDocument, readMarkdownFile } from './parser.mjs';

export const INDEX_SCHEMA_VERSION = '1.0.0';

/** Build a canonical index entry from a parsed Markdown document. */
export function buildIndexEntry(doc, relativePath) {
  const fm = doc.frontmatter ?? {};
  const rawCategory = fm.category ?? fm.tag ?? fm.column;
  const category = normalizeCategory(typeof rawCategory === 'string' ? rawCategory : '未分类');
  return {
    id: fm.id ?? null,
    title: fm.title ?? doc.title,
    slug: fm.slug ?? null,
    year: fm.year ?? null,
    tag: fm.tag ?? null,
    column: fm.column ?? null,
    category,
    path: normalizePath(relativePath),
    source_path: fm.source_path ?? null,
    source_sha256: fm.source_sha256 ?? null,
    bodySha256: doc.bodySha256,
    imageCount: doc.imageUrls.length,
    linkCounts: doc.linkCounts,
    digestItemCount: doc.digest.itemCount,
    categories: doc.digest.categories,
  };
}
