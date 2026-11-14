/**
 * Deterministic Markdown rendering for generated index, category, and tag pages.
 *
 * Generated pages are navigation surfaces only: risky content is labelled with
 * review markers and listed in a dedicated quarantine section, never rewritten.
 */
import { normalizePath } from './paths.mjs';

/** Escape characters that would break Markdown link titles or table cells. */
export function escapeMarkdown(value) {
  return String(value ?? '')
    .replace(/\\/gu, '\\\\')
    .replace(/\|/gu, '\\|')
    .replace(/\[/gu, '\\[')
    .replace(/\]/gu, '\\]')
    .replace(/`/gu, '\\`')
    .replace(/\r?\n/gu, ' ')
    .trim();
}

/** Convert a root-relative Markdown path into a root-relative doc link. */
export function articleHref(relativePath, { fromDir = 'docs' } = {}) {
  const normalized = normalizePath(relativePath);
  const sourceDir = normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : '';
  const rel = fromDir === sourceDir ? normalized.split('/').pop() : relativePathFrom(fromDir, normalized);
  return encodeURI(rel).replace(/%23/gu, '#');
}

function relativePathFrom(fromDir, target) {
  const from = fromDir.split('/').filter(Boolean);
  const to = target.split('/');
  const withoutCommon = [...to];
  let depth = from.length;
  while (depth > 0 && withoutCommon[0] === from[0]) {
    withoutCommon.shift();
    from.shift();
    depth -= 1;
  }
  return [...from.map(() => '..'), ...withoutCommon].join('/');
}

export function reviewBadges(entry) {
  const markers = entry?.review?.markers ?? [];
  if (markers.length === 0) return '正常';
  return markers.map((m) => `【复核:${m.code}】`).join(' ');
}

function renderEntryLine(entry, { fromDir = 'docs' } = {}) {
  const title = escapeMarkdown(entry.title);
  const badges = reviewBadges(entry);
  const slug = escapeMarkdown(entry.slug);
  return `- [${title}](${articleHref(entry.path, { fromDir })}) — \`${slug}\` | 分类：${escapeMarkdown(entry.category)} | ${badges}`;
}

/** Render the root docs/index.md navigation page. */
export function renderIndexMarkdown(index, { output = {} } = {}) {
  const entries = index.entries ?? [];
  const review = index.reviewSummary ?? {};
  const categories = index.categories ?? {};
  const tags = index.tags ?? {};
  const categorySlugs = index.categorySlugs ?? {};
  const tagSlugs = index.tagSlugs ?? {};
  const categoryDir = output.categoriesDir ?? 'docs/categories';
  const tagDir = output.tagsDir ?? 'docs/tags';
  const lines = [
    '# 内容索引',
    '',
    `> 自动生成：schemaVersion ${index.schemaVersion ?? ''} · 生成日期 ${index.generatedAt ?? ''} · 共 ${entries.length} 篇文档`,
    '> 复核标记仅用于人工审核，不修改任何原文内容。',
    '',
    '## 概览',
    '',
    `- 需人工复核：${review.reviewRequiredCount ?? 0} 篇（隔离：${review.quarantinedCount ?? 0} 篇）`,
    `- 重复标题：${review.duplicateTitleCount ?? 0} 篇 · 中文/非 ASCII slug：${review.nonAsciiSlugCount ?? 0} 篇 · 特殊标点标题：${review.specialPunctuationCount ?? 0} 篇`,
    `- 高风险营销措辞命中：${review.highRiskPhraseCount ?? 0} 处 · 失效/可疑链接：${review.brokenLinkCount ?? 0} 处`,
    '',
    '## 分类页',
    '',
  ];
  for (const category of Object.keys(categories).sort()) {
    const pageSlug = categorySlugs[category] ?? category;
    lines.push(`- [${escapeMarkdown(category)}](${articleHref(`${categoryDir}/${pageSlug}.md`, { fromDir: 'docs' })})（${categories[category]}）`);
  }
  if (Object.keys(categories).length === 0) lines.push('- （暂无分类）');
  lines.push('', '## 标签页', '');
  for (const tag of Object.keys(tags).sort()) {
    const pageSlug = tagSlugs[tag] ?? tag;
    lines.push(`- [${escapeMarkdown(tag)}](${articleHref(`${tagDir}/${pageSlug}.md`, { fromDir: 'docs' })})（${tags[tag]}）`);
  }
  if (Object.keys(tags).length === 0) lines.push('- （暂无标签）');
  lines.push('', '## 文章列表', '');
  for (const entry of entries) lines.push(renderEntryLine(entry, { fromDir: 'docs' }));
  if (entries.length === 0) lines.push('- （暂无文章）');

  const quarantined = entries.filter((entry) => entry.review?.quarantined);
  lines.push('', '## 隔离复核清单', '');
  if (quarantined.length === 0) {
    lines.push('- （无高风险隔离文档）');
  } else {
    lines.push('> 以下文档包含高风险营销措辞，仅做标记隔离，等待人工复核；原文未被自动改写。', '');
    for (const entry of quarantined) {
      const phrases = (entry.review.highRiskPhrases ?? []).slice(0, 4).map((p) => `\`${escapeMarkdown(p.match)}\``).join('、');
      lines.push(`- [${escapeMarkdown(entry.title)}](${articleHref(entry.path, { fromDir: 'docs' })}) — 命中：${phrases || '无'}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Render a category landing page. */
export function renderCategoryMarkdown(category, entries, { output = {}, categorySlugs = {} } = {}) {
  const categoryDir = output.categoriesDir ?? 'docs/categories';
  const pageSlug = categorySlugs[category] ?? category;
  const lines = [
    `# 分类：${escapeMarkdown(category)}`,
    '',
    `> 自动生成 · ${entries.length} 篇文档 · [返回索引](${articleHref(output.indexMarkdown ?? 'docs/index.md', { fromDir: categoryDir })})`,
    '',
  ];
  for (const entry of entries) lines.push(renderEntryLine(entry, { fromDir: categoryDir }));
  if (entries.length === 0) lines.push('- （暂无文章）');
  lines.push('', `<!-- page-slug: ${escapeMarkdown(pageSlug)} -->`);
  return `${lines.join('\n')}\n`;
}

/** Render a tag landing page. */
export function renderTagMarkdown(tag, entries, { output = {}, tagSlugs = {} } = {}) {
  const tagDir = output.tagsDir ?? 'docs/tags';
  const pageSlug = tagSlugs[tag] ?? tag;
  const lines = [
    `# 标签：${escapeMarkdown(tag)}`,
    '',
    `> 自动生成 · ${entries.length} 篇文档 · [返回索引](${articleHref(output.indexMarkdown ?? 'docs/index.md', { fromDir: tagDir })})`,
    '',
  ];
  for (const entry of entries) lines.push(renderEntryLine(entry, { fromDir: tagDir }));
  if (entries.length === 0) lines.push('- （暂无文章）');
  lines.push('', `<!-- page-slug: ${escapeMarkdown(pageSlug)} -->`);
  return `${lines.join('\n')}\n`;
}

/** Build every generated Markdown artifact from a completed index. */
export function buildGeneratedPages(index, { output = {} } = {}) {
  const pages = [];
  const entries = index.entries ?? [];
  const categoryDir = output.categoriesDir ?? 'docs/categories';
  const tagDir = output.tagsDir ?? 'docs/tags';
  pages.push({ path: output.indexMarkdown ?? 'docs/index.md', content: renderIndexMarkdown(index, { output }) });
  for (const [category, count] of Object.entries(index.categories ?? {}).sort()) {
    const bucket = entries.filter((entry) => entry.category === category);
    const pageSlug = index.categorySlugs?.[category] ?? category;
    pages.push({ path: `${categoryDir}/${pageSlug}.md`, content: renderCategoryMarkdown(category, bucket, { output, categorySlugs: index.categorySlugs }) });
    if (bucket.length !== count) {
      throw new Error(`Category count mismatch for ${category}: ${bucket.length} vs ${count}`);
    }
  }
  for (const [tag, count] of Object.entries(index.tags ?? {}).sort()) {
    const bucket = entries.filter((entry) => (entry.tags ?? []).includes(tag));
    const pageSlug = index.tagSlugs?.[tag] ?? tag;
    pages.push({ path: `${tagDir}/${pageSlug}.md`, content: renderTagMarkdown(tag, bucket, { output, tagSlugs: index.tagSlugs }) });
    if (bucket.length !== count) {
      throw new Error(`Tag count mismatch for ${tag}: ${bucket.length} vs ${count}`);
    }
  }
  return pages;
}
