/**
 * Article index construction and deterministic JSON serialization.
 *
 * Reads migrated Markdown articles with frontmatter, normalizes categories,
 * attaches non-destructive review markers, and produces a reproducible index
 * document with stable ordering.
 */
import fs from 'node:fs';
import path from 'node:path';
import { IndexSerializationError } from './errors.mjs';
import { normalizeCategory, normalizeCategories, toAsciiSlug } from './slug.mjs';
import { normalizePath, safeJoin } from './paths.mjs';
import { parseMarkdownDocument, readMarkdownFile } from './parser.mjs';
import { assessDocumentSafety, pageSlugFor, resolveRules } from './safety.mjs';
import { atomicWrite } from './writer.mjs';

export const INDEX_SCHEMA_VERSION = '1.1.0';
export const DEFAULT_RULES_PATH = 'config/index-rules.json';

/** Load index generation rules from a root-relative JSON config. */
export function loadIndexRules(rootDir, relativePath = DEFAULT_RULES_PATH) {
  const full = safeJoin(rootDir, relativePath);
  try {
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (cause) {
    throw new IndexSerializationError(`Unable to load index rules: ${relativePath}`, { path: relativePath, cause });
  }
}

/** Extract normalized tag list from frontmatter (string, array, or legacy tag). */
export function extractTags(frontmatter) {
  const fm = frontmatter ?? {};
  const raw = Array.isArray(fm.tags) ? fm.tags : fm.tag ? [fm.tag] : [];
  const tags = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const value = item.trim().replace(/\s+/gu, ' ');
    if (value === '' || seen.has(value)) continue;
    seen.add(value);
    tags.push(value);
  }
  return tags.sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

/** Build a canonical index entry from a parsed Markdown document. */
export function buildIndexEntry(doc, relativePath, { text = doc.body, rules = {}, rootDir = null, duplicateTitles = [] } = {}) {
  const fm = doc.frontmatter ?? {};
  const rawCategory = fm.category ?? fm.tag ?? fm.column;
  const category = normalizeCategory(typeof rawCategory === 'string' ? rawCategory : '未分类');
  const cfg = resolveRules(rules);
  const safety = assessDocumentSafety({
    text,
    doc,
    relativePath,
    rootDir,
    rules: cfg,
  });
  const review = {
    reviewRequired: safety.reviewRequired || duplicateTitles.length > 0,
    quarantined: safety.quarantined,
    severity: duplicateTitles.length > 0 && cfg.review.severityRank[cfg.review.quarantineSeverity] <= (cfg.review.severityRank.medium ?? 2)
      ? 'medium'
      : safety.severity,
    markerOnly: cfg.review.markerOnly,
    contentModified: false,
    markers: [...safety.markers],
    highRiskPhrases: safety.highRiskPhrases,
    brokenLinks: safety.brokenLinks,
    duplicateTitles,
    nonAsciiChars: safety.slugInfo.nonAsciiChars,
    specialPunctuation: safety.punctuation,
  };
  if (duplicateTitles.length > 0 && !review.markers.some((m) => m.code === 'DUPLICATE_TITLE')) {
    review.markers.push({ code: 'DUPLICATE_TITLE', severity: 'medium', label: '重复标题', titles: duplicateTitles });
  }
  const slug = typeof fm.slug === 'string' && fm.slug !== '' ? fm.slug : null;
  const indexSlug = slug && safety.slugInfo.valid ? slug : null;
  return {
    id: fm.id ?? null,
    title: fm.title ?? doc.title,
    slug,
    indexSlug,
    year: fm.year ?? null,
    tag: fm.tag ?? null,
    column: fm.column ?? null,
    category,
    tags: extractTags(fm),
    path: normalizePath(relativePath),
    source_path: fm.source_path ?? null,
    source_sha256: fm.source_sha256 ?? null,
    bodySha256: doc.bodySha256,
    imageCount: doc.imageUrls.length,
    linkCounts: doc.linkCounts,
    digestItemCount: doc.digest.itemCount,
    categories: doc.digest.categories,
    review,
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

/**
 * Build the article index from a directory of frontmatter-bearing Markdown files.
 * Returns { index, errors } without throwing on per-document failures. Review
 * markers are additive only: they never alter source documents.
 */
export function buildIndex(rootDir, {
  relativeDir = 'docs/articles',
  generatedAt = '2026-11-26',
  rules = null,
  rulesPath = DEFAULT_RULES_PATH,
} = {}) {
  const cfg = resolveRules(rules ?? loadIndexRules(rootDir, rulesPath));
  const files = listMarkdownFiles(rootDir, relativeDir);
  const parsedDocs = [];
  const errors = [];
  const titleGroups = new Map();
  for (const relativePath of files) {
    const fullPath = safeJoin(rootDir, relativePath);
    let file;
    try {
      file = readMarkdownFile(fullPath);
    } catch (error) {
      errors.push(error.message);
      continue;
    }
    let doc;
    try {
      doc = parseMarkdownDocument(file.text, {
        path: relativePath,
        required: ['title', 'slug'],
      });
    } catch (error) {
      errors.push(error.message);
      continue;
    }
    const title = String(doc.frontmatter?.title ?? doc.title).trim();
    if (title !== '') {
      const group = titleGroups.get(title) ?? [];
      group.push(relativePath);
      titleGroups.set(title, group);
    }
    parsedDocs.push({ doc, relativePath, text: file.text });
  }
  const duplicateTitleByPath = new Map();
  for (const [title, paths] of titleGroups) {
    if (paths.length < 2) continue;
    for (const relativePath of paths) {
      const others = paths.filter((other) => other !== relativePath);
      duplicateTitleByPath.set(relativePath, { title, conflicts: others });
    }
  }
  const entries = [];
  const seenSlugs = new Set();
  const seenIndexSlugs = new Set();
  const usedCategorySlugs = new Set();
  const usedTagSlugs = new Set();
  for (const { doc, relativePath, text } of parsedDocs) {
    const dup = duplicateTitleByPath.get(relativePath);
    const entry = buildIndexEntry(doc, relativePath, {
      text,
      rules: cfg,
      rootDir,
      duplicateTitles: dup ? [{ title: dup.title, conflicts: dup.conflicts }] : [],
    });
    if (entry.slug && seenSlugs.has(entry.slug)) {
      errors.push(`Duplicate slug in index: ${entry.slug} (${relativePath})`);
      entry.review.markers.push({ code: 'DUPLICATE_SLUG', severity: 'high', label: '重复 slug' });
      entry.review.reviewRequired = true;
      entry.indexSlug = null;
    } else if (entry.slug) {
      seenSlugs.add(entry.slug);
    }
    const baseSlug = entry.indexSlug ?? (entry.slug ? toAsciiSlug(entry.slug) : '') ?? '';
    let indexSlug = pageSlugFor(baseSlug || entry.title || relativePath, { used: seenIndexSlugs, rules: cfg });
    if (entry.indexSlug && indexSlug !== entry.indexSlug) {
      indexSlug = pageSlugFor(baseSlug, { used: new Set(), rules: cfg });
      let suffix = 2;
      while (seenIndexSlugs.has(indexSlug)) {
        indexSlug = pageSlugFor(`${baseSlug}-${suffix}`, { used: new Set(), rules: cfg });
        suffix += 1;
      }
      seenIndexSlugs.add(indexSlug);
    }
    entry.indexSlug = indexSlug;
    entries.push(entry);
  }
  entries.sort((a, b) => String(a.indexSlug).localeCompare(String(b.indexSlug)));
  const categoryCounts = normalizeCategories(
    entries.reduce((acc, entry) => {
      acc[entry.category] = (acc[entry.category] ?? 0) + 1;
      return acc;
    }, {}),
  );
  const digestCategories = normalizeCategories(
    entries.reduce((acc, entry) => {
      for (const [key, count] of Object.entries(entry.categories ?? {})) {
        acc[key] = (acc[key] ?? 0) + count;
      }
      return acc;
    }, {}),
  );
  const tagCounts = {};
  for (const entry of entries) {
    for (const tag of entry.tags) tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
  }
  const categorySlugs = Object.fromEntries(Object.keys(categoryCounts).sort().map((name) => [name, pageSlugFor(name, { used: usedCategorySlugs, rules: cfg })]));
  const tagSlugs = Object.fromEntries(Object.keys(tagCounts).sort().map((name) => [name, pageSlugFor(name, { used: usedTagSlugs, rules: cfg })]));
  const reviewSummary = buildReviewSummaryFromEntries(entries);

  const index = {
    schemaVersion: INDEX_SCHEMA_VERSION,
    generatedAt,
    articleCount: entries.length,
    categories: categoryCounts,
    categorySlugs,
    tags: tagCounts,
    tagSlugs,
    digestCategories,
    bySlug: Object.fromEntries(entries.filter((e) => e.slug && e.indexSlug).map((entry) => [entry.slug, entry.path])),
    reviewSummary,
    entries,
  };
  return { index, errors };
}

function buildReviewSummaryFromEntries(entries) {
  const summary = {
    reviewRequiredCount: 0,
    quarantinedCount: 0,
    duplicateTitleCount: 0,
    duplicateSlugCount: 0,
    nonAsciiSlugCount: 0,
    specialPunctuationCount: 0,
    brokenLinkCount: 0,
    highRiskPhraseCount: 0,
    markerCounts: {},
  };
  for (const entry of entries) {
    const review = entry.review ?? {};
    if (review.reviewRequired) summary.reviewRequiredCount += 1;
    if (review.quarantined) summary.quarantinedCount += 1;
    summary.brokenLinkCount += review.brokenLinks?.length ?? 0;
    summary.highRiskPhraseCount += review.highRiskPhrases?.length ?? 0;
    const codes = new Set((review.markers ?? []).map((m) => m.code));
    if (codes.has('DUPLICATE_TITLE')) summary.duplicateTitleCount += 1;
    if (codes.has('DUPLICATE_SLUG')) summary.duplicateSlugCount += 1;
    if (codes.has('NON_ASCII_SLUG')) summary.nonAsciiSlugCount += 1;
    if (codes.has('SPECIAL_PUNCTUATION')) summary.specialPunctuationCount += 1;
    for (const code of codes) summary.markerCounts[code] = (summary.markerCounts[code] ?? 0) + 1;
  }
  summary.markerCounts = Object.fromEntries(Object.keys(summary.markerCounts).sort().map((key) => [key, summary.markerCounts[key]]));
  return summary;
}

/** Serialize an index to deterministic, newline-terminated JSON. */
export function serializeIndex(index) {
  if (!index || typeof index !== 'object' || !Array.isArray(index.entries)) {
    throw new IndexSerializationError('serializeIndex expects an index object with an entries array');
  }
  try {
    return `${JSON.stringify(index, null, 2)}\n`;
  } catch (cause) {
    throw new IndexSerializationError('Unable to serialize index to JSON', { cause });
  }
}

/** Write an index atomically to a root-relative path. */
export function writeIndex(rootDir, relativePath, index) {
  const json = serializeIndex(index);
  const target = safeJoin(rootDir, relativePath);
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.tmp`;
    fs.writeFileSync(temp, json, 'utf8');
    fs.renameSync(temp, target);
  } catch (cause) {
    throw new IndexSerializationError(`Unable to write index: ${relativePath}`, { path: relativePath, cause });
  }
  return { path: normalizePath(relativePath), bytes: Buffer.byteLength(json, 'utf8') };
}
