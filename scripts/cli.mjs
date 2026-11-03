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
export function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const command = args[0] ?? 'validate';
  const flags = args.slice(1).filter((arg) => arg.startsWith('-'));
  const positional = args.slice(1).filter((arg) => !arg.startsWith('-'));
  if (!COMMANDS.includes(command)) {
    throw new UsageError(`Unknown command: ${command}. Use one of: ${COMMANDS.join(', ')}`);
  }
  const allowed = new Set(['--refresh', '--dry-run', '--check', '--help', '-h']);
  for (const flag of flags) {
    if (!allowed.has(flag)) {
      throw new UsageError(`Unknown option: ${flag}`);
    }
  }
  if (positional.length > 0) {
    throw new UsageError(`Unexpected arguments: ${positional.join(', ')}`);
  }
  const isCommand = (name) => command === name || (command === 'audit' && name === 'validate');
  return {
    command: isCommand('inventory') ? 'inventory' : isCommand('validate') ? 'validate'
      : isCommand('migrate') ? 'migrate' : isCommand('verify') ? 'verify' : 'index',
    rawCommand: command,
    refresh: flags.includes('--refresh'),
    dryRun: flags.includes('--dry-run'),
    check: flags.includes('--check'),
    help: flags.includes('--help') || flags.includes('-h'),
  };
}

/** Read a JSON file with a typed error on invalid JSON. */
function readJson(filePath, { required = true } = {}) {
  if (!fs.existsSync(filePath)) {
    if (required) throw new UsageError(`Missing required file: ${path.relative(ROOT, filePath)}`, { path: filePath });
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (cause) {
    throw new UsageError(`Invalid JSON in ${path.relative(ROOT, filePath)}`, { path: filePath, cause });
  }
}

/** Run an imported command module with a shared error boundary. */
