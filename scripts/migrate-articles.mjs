#!/usr/bin/env node
/**
 * Migrate legacy root-level Markdown articles into docs/articles/2026/ with
 * stable ASCII slugs and YAML frontmatter, and record old -> new mappings in
 * content/migration-map.json so downstream links can be resolved safely.
 *
 * Commands:
 *   migrate [--dry-run]   Perform (or preview) the migration
 *   verify                Verify migrated files and the mapping integrity
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { analyzeDocument, extractTitle, parseFilename, ROOT } from './content-audit.mjs';
import {
  buildArticleSlug,
  parseFrontmatter,
  renderFrontmatter,
} from './lib/slug.mjs';

export const MIGRATION_SCHEMA_VERSION = '2.0.0';
export const ARTICLES_DIR = 'docs/articles/2026';
export const MIGRATION_MAP_PATH = path.join(ROOT, 'content', 'migration-map.json');
export const INVENTORY_PATH = path.join(ROOT, 'content', 'inventory.json');
export const MIGRATED_AT = '2026-10-30';

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function posix(relativePath) {
  return relativePath.split(path.sep).join('/');
}

/** Normalize a stored relative path to POSIX form without leading "./". */
export function normalizePath(input) {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new TypeError('normalizePath expects a non-empty string');
  }
  return posix(input.trim().replace(/\\/gu, '/')).replace(/^\.\//u, '');
}

/** Resolve a legacy article path to its migrated path via the mapping. */
export function resolveLegacyPath(oldPath, migrationMap) {
  const key = normalizePath(oldPath);
  if (!migrationMap || typeof migrationMap !== 'object') {
    throw new TypeError('resolveLegacyPath expects a migration map object');
  }
  const direct = migrationMap.byOldPath?.[key];
  if (direct) return direct;
  const entry = Array.isArray(migrationMap.entries)
    ? migrationMap.entries.find((item) => normalizePath(item.oldPath) === key)
    : null;
  return entry ? entry.newPath : null;
}

/** Resolve an article by its baseline id. */
export function resolveArticleById(id, migrationMap) {
  if (!migrationMap || typeof migrationMap !== 'object') {
    throw new TypeError('resolveArticleById expects a migration map object');
  }
  return migrationMap.byId?.[id] ?? null;
}

function readBaseline(rootDir) {
  if (!fs.existsSync(INVENTORY_PATH)) return null;
  const parsed = JSON.parse(fs.readFileSync(INVENTORY_PATH, 'utf8'));
  if (parsed?.schemaVersion !== '1.0.0' || !Array.isArray(parsed.documents)) {
    throw new Error('Unsupported content/inventory.json schema');
  }
  return parsed;
}
