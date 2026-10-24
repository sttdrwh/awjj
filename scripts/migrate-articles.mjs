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

/**
 * Build the migration plan for all legacy root-level Markdown documents.
 * Returns { entries, errors } without touching the filesystem.
 */
export function buildMigrationPlan(rootDir = ROOT, options = {}) {
  const baseline = options.baseline === undefined ? readBaseline(rootDir) : options.baseline;
  const filenames = fs.readdirSync(rootDir)
    .filter((name) => name.endsWith('.md'))
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  const errors = [];
  const entries = [];
  const seenSlugs = new Set();
  const baselineByName = new Map((baseline?.documents ?? []).map((doc) => [doc.filename, doc]));

  for (const filename of filenames) {
    const meta = parseFilename(filename);
    if (!meta) {
      errors.push(`Filename does not match legacy convention: ${filename}`);
      continue;
    }
    const filePath = path.join(rootDir, filename);
    const buffer = fs.readFileSync(filePath);
    let analyzed;
    try {
      analyzed = analyzeDocument(filename, buffer);
    } catch (error) {
      errors.push(`${filename}: ${error.message}`);
      continue;
    }
    const expected = baselineByName.get(filename);
    if (expected && analyzed.sha256 !== expected.sha256) {
      errors.push(`Checksum drift vs inventory.json: ${filename}`);
      continue;
    }
    const title = extractTitle(buffer.toString('utf8'));
    if (!title) {
      errors.push(`Empty headline: ${filename}`);
      continue;
    }
    if (expected && title !== expected.title) {
      errors.push(`Title drift vs inventory.json: ${filename}`);
      continue;
    }
    let slug;
    try {
      slug = buildArticleSlug(meta);
    } catch (error) {
      errors.push(`${filename}: ${error.message}`);
      continue;
    }
    if (seenSlugs.has(slug)) {
      errors.push(`Duplicate generated slug: ${slug}`);
      continue;
    }
    seenSlugs.add(slug);
    const body = buffer.toString('utf8').replace(/\r\n/gu, '\n').replace(/^\uFEFF/u, '');
    const frontmatter = {
      title,
      slug,
      id: meta.id,
      year: meta.year,
      tag: meta.tag,
      column: meta.column,
      source_path: filename,
      source_sha256: analyzed.sha256,
      migrated_at: options.migratedAt ?? MIGRATED_AT,
    };
    entries.push({
      id: meta.id,
      oldPath: filename,
      newPath: `${ARTICLES_DIR}/${slug}.md`,
      slug,
      title,
      year: meta.year,
      tag: meta.tag,
      column: meta.column,
      sourceSha256: analyzed.sha256,
      contentSha256: sha256(renderFrontmatter(frontmatter, body)),
      bodySha256: sha256(body),
      frontmatter,
    });
  }
  if (baseline && entries.length !== baseline.documents.length) {
    errors.push(`Expected ${baseline.documents.length} legacy documents, planned ${entries.length}`);
  }
  return { entries, errors };
}

/** Build the serializable migration-map.json document from plan entries. */
export function buildMigrationMap(entries, generatedAt = MIGRATED_AT, baseline = null) {
  const byOldPath = {};
  const byId = {};
  for (const entry of entries) {
    byOldPath[entry.oldPath] = entry.newPath;
    byId[entry.id] = entry.newPath;
  }
  return {
    schemaVersion: MIGRATION_SCHEMA_VERSION,
    generatedAt,
    sourceInventory: 'content/inventory.json',
    sourceSchemaVersion: baseline?.schemaVersion ?? '1.0.0',
    destinationRoot: ARTICLES_DIR,
    articleCount: entries.length,
    entries: entries.map(({ frontmatter: _frontmatter, ...record }) => record),
    byOldPath,
    byId,
  };
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, filePath);
}

/**
 * Execute the migration: write frontmatter-enhanced articles to ARTICLES_DIR,
 * remove migrated root files, and write content/migration-map.json.
 */
export function migrateArticles(rootDir = ROOT, options = {}) {
  const baseline = options.baseline === undefined ? readBaseline(rootDir) : options.baseline;
  const { entries, errors } = buildMigrationPlan(rootDir, { ...options, baseline });
  if (errors.length > 0) {
    return { ok: false, errors, entries, migrationMap: null };
  }
  if (entries.length === 0) {
    return { ok: false, errors: ['No legacy Markdown articles found to migrate'], entries, migrationMap: null };
  }
  const migrationMap = buildMigrationMap(entries, options.generatedAt ?? MIGRATED_AT, baseline);

  // Pre-flight: refuse to clobber an existing destination with different content.
  for (const entry of entries) {
    const dest = path.join(rootDir, entry.newPath);
    if (fs.existsSync(dest)) {
      const existing = fs.readFileSync(dest, 'utf8');
      if (sha256(existing) !== entry.contentSha256) {
        return {
          ok: false,
          errors: [`Destination conflict (different content): ${entry.newPath}`],
          entries,
          migrationMap: null,
        };
      }
    }
  }
  if (options.dryRun) {
    return { ok: true, errors: [], entries, migrationMap, dryRun: true };
  }

  const written = [];
  try {
    for (const entry of entries) {
      const source = path.join(rootDir, entry.oldPath);
      const dest = path.join(rootDir, entry.newPath);
      const body = fs.readFileSync(source, 'utf8').replace(/\r\n/gu, '\n').replace(/^\uFEFF/u, '');
      const content = renderFrontmatter(entry.frontmatter, body);
      if (sha256(content) !== entry.contentSha256) {
        throw new Error(`Content hash mismatch before write: ${entry.newPath}`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const existed = fs.existsSync(dest);
      fs.writeFileSync(dest, content, 'utf8');
      written.push({ oldPath: entry.oldPath, newPath: entry.newPath, existed });
    }
    for (const entry of entries) {
      const source = path.join(rootDir, entry.oldPath);
      if (fs.existsSync(source)) fs.unlinkSync(source);
    }
    writeJsonAtomic(path.join(rootDir, 'content', 'migration-map.json'), migrationMap);
  } catch (error) {
    // Roll back destinations that did not exist before this run so a failed
    // migration never leaves split state.
    for (const item of written) {
      if (item.existed) continue;
      const dest = path.join(rootDir, item.newPath);
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
    }
    return { ok: false, errors: [`Migration aborted: ${error.message}`], entries, migrationMap: null };
  }
  return { ok: true, errors: [], entries, migrationMap };
}

/** Verify that every mapping entry points to a valid migrated article. */
