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

/** Recursively collect POSIX relative paths of .md files beneath a directory. */
export function listMarkdownFiles(rootDir, relativeDir = '.') {
  const base = relativeDir === '.' ? path.resolve(rootDir) : safeJoin(rootDir, relativeDir);
  if (!fs.existsSync(base)) {
    return [];
  }
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        out.push(normalizePath(path.relative(path.resolve(rootDir), full)));
      }
    }
  };
  walk(base);
  return out.sort((a, b) => a.localeCompare(b));
}
