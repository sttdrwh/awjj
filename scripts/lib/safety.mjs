/**
 * Non-destructive safety assessment for indexed documents.
 *
 * Every detection here produces review markers stored in the generated index;
 * source Markdown is never rewritten. Markers exist solely to route suspicious
 * documents to human review (quarantine).
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from './parser.mjs';
import { normalizePath } from './paths.mjs';

/** Stable marker definitions used in index and generated pages. */
export const REVIEW_MARKERS = Object.freeze({
  HIGH_RISK_MARKETING: Object.freeze({ code: 'HIGH_RISK_MARKETING', severity: 'high', label: '高风险营销措辞' }),
  BROKEN_LINK: Object.freeze({ code: 'BROKEN_LINK', severity: 'medium', label: '失效或可疑链接' }),
  DUPLICATE_TITLE: Object.freeze({ code: 'DUPLICATE_TITLE', severity: 'medium', label: '重复标题' }),
  NON_ASCII_SLUG: Object.freeze({ code: 'NON_ASCII_SLUG', severity: 'medium', label: '非 ASCII 中文 slug' }),
  INVALID_SLUG: Object.freeze({ code: 'INVALID_SLUG', severity: 'medium', label: 'slug 格式不合规' }),
  SPECIAL_PUNCTUATION: Object.freeze({ code: 'SPECIAL_PUNCTUATION', severity: 'low', label: '标题含特殊标点' }),
});

const DEFAULT_RULES = Object.freeze({
  slug: { asciiPattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$', maxPageSlugLength: 120, hashFallbackLength: 8 },
  title: { punctuationPattern: '[\\u3000-\\u303F\\uFF00-\\uFFEF<>|*?"\'\\\\^`~\\[\\]{}()《》【】「」『』：；，。！？、—…]+' },
  review: {
    markerOnly: true,
    rewriteContent: false,
    quarantineSeverity: 'high',
    severityRank: { low: 1, medium: 2, high: 3 },
    maxPhraseMatchesPerDocument: 24,
    maxBrokenLinksPerDocument: 24,
    maxPunctuationChars: 16,
  },
  highRiskPhrases: [],
  brokenLinks: {
    forbiddenProtocols: ['javascript:', 'data:', 'vbscript:', 'file:'],
    allowedRelativeExtensions: ['.md', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'],
    flagSuspiciousUnicodeHost: true,
  },
});

/** Merge caller-supplied rule sections with defaults. */
export function resolveRules(rules = {}) {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
    throw new TypeError('resolveRules expects a rules object');
  }
  return {
    slug: { ...DEFAULT_RULES.slug, ...(rules.slug ?? {}) },
    title: { ...DEFAULT_RULES.title, ...(rules.title ?? {}) },
    review: { ...DEFAULT_RULES.review, ...(rules.review ?? {}), severityRank: { ...DEFAULT_RULES.review.severityRank, ...(rules.review?.severityRank ?? {}) } },
    highRiskPhrases: Array.isArray(rules.highRiskPhrases) ? rules.highRiskPhrases : DEFAULT_RULES.highRiskPhrases,
    brokenLinks: { ...DEFAULT_RULES.brokenLinks, ...(rules.brokenLinks ?? {}) },
  };
}

/** Compute the 1-based line/column of a character offset in normalized text. */
export function offsetToLineColumn(text, offset) {
  let line = 1;
  let column = 1;
  for (let i = 0; i < Math.min(offset, text.length); i += 1) {
    if (text[i] === '\n') {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

/** Detect configured high-risk marketing phrases with source line positions. */
export function findHighRiskMatches(text, rules = {}) {
  if (typeof text !== 'string') {
    throw new TypeError('findHighRiskMatches expects a string');
  }
  const cfg = resolveRules(rules);
  const limit = Math.max(0, cfg.review.maxPhraseMatchesPerDocument);
  const normalized = text.replace(/\r\n/gu, '\n');
  const matches = [];
  const seen = new Set();
  for (const rule of cfg.highRiskPhrases) {
    if (!rule || typeof rule.pattern !== 'string') continue;
    let regex;
    try {
      regex = new RegExp(rule.pattern, 'gu');
    } catch {
      continue;
    }
    for (const hit of normalized.matchAll(regex)) {
      if (matches.length >= limit) return matches;
      const match = hit[0];
      if (!match) continue;
      const pos = offsetToLineColumn(normalized, hit.index);
      const key = `${rule.code}|${pos.line}|${match}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push({
        code: rule.code,
        label: rule.label ?? rule.code,
        severity: rule.severity ?? 'high',
        match,
        line: pos.line,
        column: pos.column,
      });
    }
  }
  return matches;
}

/** Extract unique special punctuation characters found in a title. */
export function findSpecialPunctuation(text, rules = {}) {
  if (typeof text !== 'string') {
    throw new TypeError('findSpecialPunctuation expects a string');
  }
  const cfg = resolveRules(rules);
  const limit = Math.max(0, cfg.review.maxPunctuationChars);
  let regex;
  try {
    regex = new RegExp(cfg.title.punctuationPattern, 'gu');
  } catch {
    return [];
  }
  const chars = [];
  const seen = new Set();
  for (const hit of text.matchAll(regex)) {
    if (chars.length >= limit) break;
    if (!seen.has(hit[0])) {
      seen.add(hit[0]);
      chars.push(hit[0]);
    }
  }
  return chars;
}

/** Check whether a frontmatter slug is ASCII and conforms to the canonical pattern. */
export function inspectSlug(slug, rules = {}) {
  const cfg = resolveRules(rules);
  const value = typeof slug === 'string' ? slug : '';
  let pattern;
  try {
    pattern = new RegExp(cfg.slug.asciiPattern, 'u');
  } catch {
    pattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
  }
  const nonAsciiChars = [...new Set([...value].filter((ch) => ch.codePointAt(0) > 0x7f))];
  const ascii = nonAsciiChars.length === 0 && value !== '';
  return {
    ascii,
    valid: pattern.test(value),
    nonAsciiChars,
    markers: [
      ...(nonAsciiChars.length > 0 ? [REVIEW_MARKERS.NON_ASCII_SLUG.code] : []),
      ...(!pattern.test(value) ? [REVIEW_MARKERS.INVALID_SLUG.code] : []),
    ],
  };
}

/** Build a collision-safe ASCII identifier for generated page filenames. */
export function pageSlugFor(text, { used = new Set(), rules = {} } = {}) {
  const cfg = resolveRules(rules);
  const base = String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{Script=Han}\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, Math.max(1, cfg.slug.maxPageSlugLength));
  const transliterated = base.replace(/[\p{Script=Han}]/gu, (ch) => `u${ch.codePointAt(0).toString(16)}`);
  const digest = sha256(String(text ?? '')).slice(0, Math.max(4, cfg.slug.hashFallbackLength));
  let candidate = transliterated ? `${transliterated}-${digest}` : `page-${digest}`;
  candidate = candidate.replace(/-+/gu, '-').replace(/^-|-$/gu, '');
  if (!candidate || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(candidate)) {
    candidate = `page-${digest}`;
  }
  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let suffix = 2;
  while (used.has(`${candidate}-${suffix}`)) suffix += 1;
  const final = `${candidate}-${suffix}`;
  used.add(final);
  return final;
}

const MARKDOWN_LINK_RE = /(!?\[[^\]]*\])\(\s*([^)]*)\s*\)/gu;
const REFERENCE_DEF_RE = /^\s*\[[^\]]+\]:\s*(\S+)/gmu;
const BARE_URL_RE = /https?:\/\/[^\s<>"'\]）】〉]+/gu;

function collectLinkTargets(text) {
  const normalized = text.replace(/\r\n/gu, '\n');
  const found = [];
  for (const match of normalized.matchAll(MARKDOWN_LINK_RE)) {
    found.push({ target: match[2].trim(), offset: match.index + match[1].length });
  }
  for (const match of normalized.matchAll(REFERENCE_DEF_RE)) {
    found.push({ target: match[1].trim(), offset: match.index + match[0].lastIndexOf(match[1]) });
  }
  const bare = [...normalized.matchAll(BARE_URL_RE)].map((match) => ({ target: match[0], offset: match.index }));
  for (const item of bare) {
    if (!found.some((existing) => existing.target === item.target || existing.target.includes(item.target))) {
      found.push(item);
    }
  }
  return found.sort((a, b) => a.offset - b.offset);
}

/** Detect malformed, forbidden, suspicious, or missing relative link targets. */
export function findBrokenLinks(text, { rootDir = null, relativePath = null, rules = {} } = {}) {
  if (typeof text !== 'string') {
    throw new TypeError('findBrokenLinks expects a string');
  }
  const cfg = resolveRules(rules);
  const linkCfg = cfg.brokenLinks;
  const limit = Math.max(0, cfg.review.maxBrokenLinksPerDocument);
  const normalized = text.replace(/\r\n/gu, '\n');
  const forbidden = linkCfg.forbiddenProtocols.map((p) => p.toLowerCase());
  const allowedExt = linkCfg.allowedRelativeExtensions.map((e) => e.toLowerCase());
  const broken = [];
  let checked = 0;

  for (const { target, offset } of collectLinkTargets(normalized)) {
    checked += 1;
    if (broken.length >= limit) break;
    let url = target;
    let reason = null;
    if (url === '' || url === '<>' || url === '[]') {
      reason = 'EMPTY_TARGET';
    } else if (forbidden.some((protocol) => url.toLowerCase().startsWith(protocol))) {
      reason = 'FORBIDDEN_PROTOCOL';
    } else {
      const trailing = /[.,;:!?，。！？；：]+$/u.exec(url);
      if (trailing && !/^https?:\/\//iu.test(url)) {
        url = url.slice(0, -trailing[0].length);
      }
      const scheme = /^([a-z][a-z0-9+.-]*):/iu.exec(url);
      if (!scheme) {
        const clean = url.replace(/[?#].*$/u, '');
        const parts = clean.split('/');
        if (parts.includes('..')) {
          reason = 'PATH_TRAVERSAL';
        } else {
          const ext = path.posix.extname(clean).toLowerCase();
          if (ext && !allowedExt.includes(ext)) {
            reason = 'DISALLOWED_EXTENSION';
          } else if (rootDir && relativePath && clean !== '') {
            const baseDir = path.posix.dirname(normalizePath(relativePath));
            const resolved = path.posix.normalize(path.posix.join(baseDir, clean));
            if (resolved.startsWith('..') || path.posix.isAbsolute(resolved)) {
              reason = 'PATH_TRAVERSAL';
            } else {
              const full = path.resolve(rootDir, ...resolved.split('/'));
              if (!full.startsWith(path.resolve(rootDir) + path.sep) || !fs.existsSync(full)) {
                reason = 'MISSING_TARGET';
              }
            }
          } else if (clean === '') {
            reason = 'EMPTY_TARGET';
          }
        }
      } else if (/^https?$/iu.test(scheme[1])) {
        let parsed;
        try {
          parsed = new URL(url);
        } catch {
          reason = 'MALFORMED_URL';
        }
        if (!reason && (!parsed.hostname || !parsed.hostname.includes('.'))) {
          reason = 'MALFORMED_URL';
        }
        if (!reason && linkCfg.flagSuspiciousUnicodeHost && /[^\x21-\x7e]/u.test(parsed.hostname)) {
          reason = 'SUSPICIOUS_UNICODE_HOST';
        }
        if (!reason && trailing) {
          reason = 'TRAILING_PUNCTUATION';
        }
      } else {
        reason = 'UNSUPPORTED_PROTOCOL';
      }
    }
    if (reason) {
      const pos = offsetToLineColumn(normalized, offset);
      broken.push({
        code: REVIEW_MARKERS.BROKEN_LINK.code,
        reason,
        severity: REVIEW_MARKERS.BROKEN_LINK.severity,
        url: target,
        line: pos.line,
        column: pos.column,
      });
    }
  }
  return { broken, checked };
}

/** Aggregate review markers for a single document without touching its content. */
export function assessDocumentSafety({ text, doc = null, relativePath = '', rootDir = null, rules = {} }) {
  if (typeof text !== 'string') {
    throw new TypeError('assessDocumentSafety expects text to be a string');
  }
  const cfg = resolveRules(rules);
  const markers = [];
  const add = (code, detail = {}) => {
    const def = REVIEW_MARKERS[code] ?? { code, severity: 'low', label: code };
    markers.push({ code, severity: def.severity, label: def.label, ...detail });
  };

  const frontmatter = doc?.frontmatter ?? {};
  const slugInfo = inspectSlug(frontmatter.slug, cfg);
  for (const code of slugInfo.markers) add(code, { slug: frontmatter.slug ?? null });

  const title = typeof frontmatter.title === 'string' ? frontmatter.title : (doc?.title ?? '');
  const punctuation = findSpecialPunctuation(title, cfg);
  if (punctuation.length > 0) {
    add(REVIEW_MARKERS.SPECIAL_PUNCTUATION.code, { chars: punctuation });
  }

  const phrases = findHighRiskMatches(text, cfg);
  if (phrases.length > 0) {
    const perCode = new Map();
    for (const phrase of phrases) {
      const entry = perCode.get(phrase.code) ?? { code: phrase.code, label: phrase.label, severity: phrase.severity, count: 0, samples: [] };
      entry.count += 1;
      if (entry.samples.length < 3) entry.samples.push(phrase.match);
      perCode.set(phrase.code, entry);
    }
    add(REVIEW_MARKERS.HIGH_RISK_MARKETING.code, {
      phraseCount: phrases.length,
      phraseCodes: [...perCode.keys()].sort(),
      samples: phrases.slice(0, 3).map((p) => ({ code: p.code, match: p.match, line: p.line })),
    });
  }

  const linkInfo = findBrokenLinks(text, { rootDir, relativePath, rules: cfg });
  if (linkInfo.broken.length > 0) {
    add(REVIEW_MARKERS.BROKEN_LINK.code, {
      brokenCount: linkInfo.broken.length,
      reasons: [...new Set(linkInfo.broken.map((b) => b.reason))].sort(),
      samples: linkInfo.broken.slice(0, 3).map((b) => ({ reason: b.reason, url: b.url, line: b.line })),
    });
  }

  const rank = cfg.review.severityRank;
  const severity = markers.reduce((worst, marker) => (
    (rank[marker.severity] ?? 0) > (rank[worst] ?? 0) ? marker.severity : worst
  ), 'low');
  const quarantineLevel = rank[cfg.review.quarantineSeverity] ?? rank.high;
  const quarantined = (rank[severity] ?? 0) >= quarantineLevel;

  return {
    reviewRequired: markers.length > 0,
    quarantined,
    severity,
    markerOnly: cfg.review.markerOnly,
    contentModified: false,
    markers,
    highRiskPhrases: phrases,
    brokenLinks: linkInfo.broken,
    slugInfo,
    punctuation,
  };
}

/** Tally review fields across built index entries. */
export function buildReviewSummary(entries) {
  const markerCounts = {};
  let reviewRequiredCount = 0;
  let quarantinedCount = 0;
  let duplicateTitleCount = 0;
  let nonAsciiSlugCount = 0;
  let specialPunctuationCount = 0;
  let brokenLinkCount = 0;
  let highRiskPhraseCount = 0;
  for (const entry of entries) {
    const review = entry.review;
    if (!review) continue;
    if (review.reviewRequired) reviewRequiredCount += 1;
    if (review.quarantined) quarantinedCount += 1;
    brokenLinkCount += review.brokenLinks?.length ?? 0;
    highRiskPhraseCount += review.highRiskPhrases?.length ?? 0;
    if (review.duplicateTitles?.length > 0) duplicateTitleCount += 1;
    for (const marker of review.markers ?? []) {
      markerCounts[marker.code] = (markerCounts[marker.code] ?? 0) + 1;
    }
    if (markerCounts.NON_ASCII_SLUG && review.markers.some((m) => m.code === 'NON_ASCII_SLUG')) nonAsciiSlugCount += 1;
    if (review.markers.some((m) => m.code === 'SPECIAL_PUNCTUATION')) specialPunctuationCount += 1;
  }
  return {
    reviewRequiredCount,
    quarantinedCount,
    duplicateTitleCount,
    nonAsciiSlugCount,
    specialPunctuationCount,
    brokenLinkCount,
    highRiskPhraseCount,
    markerCounts: Object.fromEntries(Object.keys(markerCounts).sort().map((key) => [key, markerCounts[key]])),
  };
}
