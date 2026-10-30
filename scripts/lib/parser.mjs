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
