#!/usr/bin/env node
/**
 * Unified content pipeline command entry point.
 *
 * Commands:
 *   inventory [--refresh]      Build or verify content/inventory.json
 *   validate  [--refresh]      Validate legacy baseline conventions
 *   migrate   [--dry-run]      Migrate root documents to docs/articles/2026
 *   verify                     Verify migration map and migrated articles
 *   index     [--check]        Build or verify content/index.json
 *   audit                      Alias of validate
 *
 * Exit codes:
 *   0 OK, 1 validation, 2 usage, 3 file read, 4 frontmatter,
 *   5 invalid path, 6 slug, 7 index serialization.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT_CODES, UsageError, exitCodeFor, formatError } from './lib/errors.mjs';
import { buildIndex, serializeIndex, writeIndex } from './lib/indexer.mjs';
import { safeJoin } from './lib/paths.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const INDEX_PATH = path.join(ROOT, 'content', 'index.json');
export const COMMANDS = Object.freeze(['inventory', 'validate', 'migrate', 'verify', 'index', 'audit']);

/** Parse and validate CLI arguments. */
