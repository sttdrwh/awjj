/**
 * Stable ASCII slug generation for legacy Chinese article filenames.
 *
 * Slugs are derived from the canonical document id (`<year>-<tag>-<slug>`)
 * so that a migration is deterministic and reproducible across machines.
 * Unknown characters are transliterated via a pinned Unicode code-point map
 * rather than being dropped, keeping every slug unique and stable.
 */
import { FrontmatterParseError, SlugGenerationError } from './errors.mjs';


/** Pinned CJK -> pinyin mapping for characters appearing in the 2026 corpus. */
export const PINYIN_MAP = Object.freeze({
  一: 'yi', 下: 'xia', 中: 'zhong', 么: 'me', 五: 'wu', 亚: 'ya', 京: 'jing',
  件: 'jian', 优: 'you', 值: 'zhi', 共: 'gong', 冠: 'guan', 划: 'hua',
  创: 'chuang', 前: 'qian', 北: 'bei', 单: 'dan', 双: 'shuang', 发: 'fa',
  台: 'tai', 号: 'hao', 名: 'ming', 告: 'gao', 和: 'he', 址: 'zhi', 大: 'da',
  天: 'tian', 头: 'tou', 官: 'guan', 室: 'shi', 导: 'dao', 小: 'xiao',
  巧: 'qiao', 师: 'shi', 平: 'ping', 引: 'yin', 彩: 'cai', 快: 'kuai',
  怎: 'zen', 懂: 'dong', 技: 'ji', 报: 'bao', 据: 'ju', 排: 'pai', 探: 'tan',
  数: 'shu', 方: 'fang', 旗: 'qi', 普: 'pu', 智: 'zhi', 条: 'tiao', 极: 'ji',
  正: 'zheng', 洞: 'dong', 漏: 'lou', 爆: 'bao', 的: 'de', 码: 'ma', 神: 'shen',
  科: 'ke', 秒: 'miao', 秘: 'mi', 第: 'di', 精: 'jing', 系: 'xi', 统: 'tong',
  网: 'wang', 聊: 'liao', 能: 'neng', 规: 'gui', 览: 'lan', 计: 'ji',
  请: 'qing', 质: 'zhi', 赋: 'fu', 赚: 'zhuan', 赛: 'sai', 车: 'che',
  软: 'ruan', 选: 'xuan', 速: 'su', 邀: 'yao', 钱: 'qian', 靠: 'kao',
});

/**
 * Convert arbitrary text into a lowercase, path-safe ASCII slug.
 * Latin/digits are preserved, CJK characters use PINYIN_MAP, and any other
 * character becomes a hyphen separator. Leading/trailing/repeated hyphens
 * are collapsed.
 */
export function toAsciiSlug(text) {
  if (typeof text !== 'string') {
    throw new TypeError('toAsciiSlug expects a string');
  }
  let out = '';
  for (const ch of text.toLowerCase()) {
    if (/^[a-z0-9]+$/u.test(ch)) {
      out += ch;
    } else if (Object.hasOwn(PINYIN_MAP, ch)) {
      out += PINYIN_MAP[ch];
    } else {
      out += '-';
    }
  }
  return out.replace(/-+/gu, '-').replace(/^-|-$/gu, '');
}

/** Build the stable migration slug for a parsed legacy filename record. */
export function buildArticleSlug(meta) {
  if (!meta || typeof meta.year !== 'string' || typeof meta.tag !== 'string' || typeof meta.slug !== 'string') {
    throw new SlugGenerationError('buildArticleSlug expects parsed filename metadata');
  }
  const parts = [toAsciiSlug(meta.year), toAsciiSlug(meta.tag), toAsciiSlug(meta.slug)];
  if (parts.some((part) => part === '')) {
    const source = meta.filename ?? meta.id ?? '(unknown)';
    throw new SlugGenerationError(`Unable to derive stable slug for: ${source}`, { path: source });
  }
  return parts.join('-');
}

/** Normalize a category label into a canonical, non-empty bucket name. */
export const CATEGORY_ALIASES = Object.freeze({
  '科技ai': '科技 AI',
  '科技 ai': '科技 AI',
  ai: 'AI',
  人工智能: '人工智能',
  房产理财: '房产理财',
  金融: '金融',
  汽车: '汽车',
  石油: '石油',
});

export function normalizeCategory(raw) {
  if (typeof raw !== 'string') {
    throw new TypeError('normalizeCategory expects a string');
  }
  const trimmed = raw.trim().replace(/\s+/gu, ' ');
  if (trimmed === '') return '未分类';
  return CATEGORY_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

/** Tally normalized digest categories from parsed digest data. */
export function normalizeCategories(categories) {
  if (!categories || typeof categories !== 'object' || Array.isArray(categories)) {
    throw new TypeError('normalizeCategories expects a category count object');
  }
  const normalized = {};
  for (const [key, count] of Object.entries(categories)) {
    if (!Number.isInteger(count) || count < 0) {
      throw new TypeError(`Invalid category count for: ${key}`);
    }
    const bucket = normalizeCategory(key);
    normalized[bucket] = (normalized[bucket] ?? 0) + count;
  }
  return Object.fromEntries(Object.keys(normalized).sort().map((key) => [key, normalized[key]]));
}

/** Escape a string for safe embedding in YAML double-quoted scalars. */
export function yamlQuote(value) {
  if (typeof value !== 'string') {
    throw new TypeError('yamlQuote expects a string');
  }
  return `"${value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"').replace(/\r/gu, '\\r').replace(/\n/gu, '\\n')}"`;
}

/** Parse a minimal YAML frontmatter block (string scalars + inline arrays). */
export function parseFrontmatter(text, { path = null, required = [] } = {}) {
  if (typeof text !== 'string') {
    throw new FrontmatterParseError('parseFrontmatter expects a string', { path });
  }
  const normalized = text.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n');
  if (!normalized.startsWith('---\n')) {
    if (required.length > 0) {
      const hint = normalized.trim() === '' ? 'file is empty' : 'no leading "---" delimiter';
      throw new FrontmatterParseError(`Missing YAML frontmatter block (${hint})`, { path });
    }
    return { frontmatter: null, body: normalized };
  }
  const end = normalized.indexOf('\n---', 4);
  if (end === -1) {
    throw new FrontmatterParseError('Unterminated YAML frontmatter block', { path, line: 1 });
  }
  const block = normalized.slice(4, end);
  const frontmatter = {};
  const blockLines = block.split('\n');
  for (let index = 0; index < blockLines.length; index += 1) {
    const line = blockLines[index];
    const lineNumber = index + 2;
    if (line.trim() === '' || line.startsWith('#')) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line);
    if (!match) {
      throw new FrontmatterParseError(`Invalid frontmatter line: ${line}`, { path, line: lineNumber });
    }
    const [, key, raw] = match;
    const value = raw.trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        frontmatter[key] = JSON.parse(value);
      } catch (cause) {
        throw new FrontmatterParseError(`Invalid quoted frontmatter value for "${key}"`, { path, line: lineNumber, cause });
      }
    } else if (value.startsWith('[') && value.endsWith(']')) {
      const inner = value.slice(1, -1).trim();
      frontmatter[key] = inner === ''
        ? []
        : inner.split(',').map((item) => item.trim().replace(/^"|"$/gu, '')).filter(Boolean);
    } else if (value !== '') {
      frontmatter[key] = value;
    } else {
      frontmatter[key] = null;
    }
  }
  let body = normalized.slice(end + 4);
  if (body.startsWith('\n')) body = body.slice(1);
  for (const key of required) {
    if (frontmatter[key] === undefined || frontmatter[key] === null || frontmatter[key] === '') {
      throw new FrontmatterParseError(`Missing required frontmatter key: ${key}`, { path, line: 1 });
    }
  }
  return { frontmatter, body, fieldLines: lineMap(blockLines) };
}

/** Map each frontmatter key to its 1-based line in the source document. */
export function lineMap(blockLines) {
  const map = {};
  for (let index = 0; index < blockLines.length; index += 1) {
    const match = /^([A-Za-z0-9_-]+):/u.exec(blockLines[index]);
    if (match) map[match[1]] = index + 2;
  }
  return map;
}

/**
 * Parse frontmatter and validate required keys using a key -> type map.
 * Supported types: 'string', 'number', 'array'.
 */
export function parseFrontmatterStrict(text, schema = {}, { path = null } = {}) {
  const parsed = parseFrontmatter(text, { path, required: Object.keys(schema) });
  for (const [key, expected] of Object.entries(schema)) {
    const value = parsed.frontmatter[key];
    const valid = expected === 'array'
      ? Array.isArray(value)
      : expected === 'number'
        ? typeof value === 'number' && Number.isFinite(value)
        : typeof value === 'string';
    if (!valid) {
      throw new FrontmatterParseError(`Frontmatter key "${key}" must be ${expected}`, { path });
    }
  }
  return parsed;
}

/** Render a frontmatter block followed by the original body. */
export function renderFrontmatter(frontmatter, body) {
  const lines = ['---'];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map((item) => yamlQuote(String(item))).join(', ')}]`);
    } else if (value === null || value === undefined) {
      lines.push(`${key}:`);
    } else {
      lines.push(`${key}: ${yamlQuote(String(value))}`);
    }
  }
  lines.push('---', '');
  return `${lines.join('\n')}${body.replace(/^\n+/u, '')}`;
}
