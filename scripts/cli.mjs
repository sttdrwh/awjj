#!/usr/bin/env node
/**
 * Unified content pipeline command entry point.
 *
 * Commands:
 *   inventory [--refresh]      Build or verify content/inventory.json
 *   validate  [--refresh]      Validate legacy baseline conventions
 *   migrate   [--dry-run]      Migrate root documents to docs/articles/2026
 *   verify                     Verify migration map and migrated articles
 *   index     [--check]        Build or verify index JSON and generated pages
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
import { buildIndex, loadIndexRules, serializeIndex } from './lib/indexer.mjs';
import { buildGeneratedPages } from './lib/pages.mjs';
import { safeJoin } from './lib/paths.mjs';
import { atomicWriteBatch, serializeJson } from './lib/writer.mjs';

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
async function runCommand(parsed) {
  if (parsed.help) {
    console.log([
      'Usage: node scripts/cli.mjs <command> [options]',
      '',
      'Commands:',
      '  inventory [--refresh]   Build or verify content/inventory.json',
      '  validate  [--refresh]   Validate legacy baseline conventions',
      '  migrate   [--dry-run]   Plan or execute article migration',
      '  verify                  Verify migrated articles and mapping',
      '  index     [--check]     Build or verify content/index.json',
      '  audit                   Alias of validate',
    ].join('\n'));
    return EXIT_CODES.OK;
  }
  try {
    switch (parsed.command) {
      case 'inventory':
      case 'validate': {
        const { validateDocuments } = await import('./content-audit.mjs');
        const baseline = parsed.refresh ? null : readJson(safeJoin(ROOT, 'content', 'inventory.json'), { required: false });
        const { current, errors } = validateDocuments(ROOT, baseline);
        if (parsed.command === 'inventory') {
          if (baseline && errors.length > 0) {
            console.error('Baseline drift detected; use --refresh to regenerate:');
            for (const error of errors) console.error(`  - ${error}`);
            return EXIT_CODES.VALIDATION;
          }
          if (!baseline || parsed.refresh) {
            fs.mkdirSync(path.dirname(safeJoin(ROOT, 'content', 'inventory.json')), { recursive: true });
            fs.writeFileSync(safeJoin(ROOT, 'content', 'inventory.json'), `${JSON.stringify(current, null, 2)}\n`, 'utf8');
            console.log(`Wrote baseline inventory: ${current.documents.length} documents`);
          } else {
            console.log(`Baseline inventory matches: ${current.documents.length} documents`);
          }
          return EXIT_CODES.OK;
        }
        if (errors.length > 0) {
          console.error('Validation failed:');
          for (const error of errors) console.error(`  - ${error}`);
          return EXIT_CODES.VALIDATION;
        }
        console.log(`Validation passed: ${current.documents.length} documents, ${current.baseline.commonLineCount} shared lines`);
        return EXIT_CODES.OK;
      }
      case 'migrate': {
        const { migrateArticles } = await import('./migrate-articles.mjs');
        const result = migrateArticles(ROOT, { dryRun: parsed.dryRun });
        if (!result.ok) {
          console.error('Migration failed:');
          for (const error of result.errors) console.error(`  - ${error}`);
          return EXIT_CODES.VALIDATION;
        }
        if (parsed.dryRun) {
          console.log(`Dry run: ${result.entries.length} articles planned`);
          for (const entry of result.entries) console.log(`  ${entry.oldPath} -> ${entry.newPath}`);
        } else {
          console.log(`Migrated ${result.entries.length} articles into docs/articles/2026`);
        }
        return EXIT_CODES.OK;
      }
      case 'verify': {
        const { verifyMigration } = await import('./migrate-articles.mjs');
        const result = verifyMigration(ROOT);
        if (!result.ok) {
          console.error('Migration verification failed:');
          for (const error of result.errors) console.error(`  - ${error}`);
          return EXIT_CODES.VALIDATION;
        }
        console.log(`Migration verified: ${result.checked} articles`);
        return EXIT_CODES.OK;
      }
      case 'index': {
        const rules = loadIndexRules(ROOT);
        const output = rules.output ?? {};
        const { index, errors } = buildIndex(ROOT, { rules });
        if (errors.length > 0) {
          console.error('Index build failed:');
          for (const error of errors) console.error(`  - ${error}`);
          return EXIT_CODES.VALIDATION;
        }
        const indexJsonPath = output.indexJson ?? 'content/index.json';
        const expected = [
          { path: indexJsonPath, content: serializeIndex(index) },
          ...buildGeneratedPages(index, { output }),
        ];
        if (parsed.check) {
          for (const item of expected) {
            const existingPath = safeJoin(ROOT, item.path);
            if (!fs.existsSync(existingPath)) {
              console.error(`Index check failed: ${item.path} is missing; run "npm run index"`);
              return EXIT_CODES.INDEX;
            }
            if (fs.readFileSync(existingPath, 'utf8') !== item.content) {
              console.error(`Index check failed: ${item.path} is out of date; run "npm run index"`);
              return EXIT_CODES.INDEX;
            }
          }
          console.log(`Index verified: ${index.articleCount} articles, ${expected.length} artifacts`);
          return EXIT_CODES.OK;
        }
        const result = atomicWriteBatch(ROOT, expected, {
          validate: (relativePath, content) => {
            if (typeof content !== 'string' || content.trim() === '') {
              throw new Error(`Empty generated artifact: ${relativePath}`);
            }
          },
        });
        const summary = index.reviewSummary;
        console.log(`Wrote ${result.written.length} artifacts (${result.bytes} bytes): ${index.articleCount} articles`);
        console.log(`Review markers: ${summary.reviewRequiredCount} flagged, ${summary.quarantinedCount} quarantined, ${summary.highRiskPhraseCount} high-risk phrases, ${summary.brokenLinkCount} broken links`);
        return EXIT_CODES.OK;
      }
      default:
        throw new UsageError(`Unhandled command: ${parsed.command}`);
    }
  } catch (error) {
    console.error(formatError(error));
    return exitCodeFor(error);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const parsed = (() => {
    try {
      return parseArgs(process.argv.slice(2));
    } catch (error) {
      console.error(formatError(error));
      process.exitCode = exitCodeFor(error);
      return null;
    }
  })();
  if (parsed) {
    runCommand(parsed).then((code) => {
      process.exitCode = code;
    });
  }
}
