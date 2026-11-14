#!/usr/bin/env node
/**
 * Generate content/index.json plus docs/index.md, category pages, and tag pages.
 *
 * Uses the unified CLI index command so that all artifacts are written in one
 * atomic batch; any failure restores the previous generation.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, parseArgs, } from './cli.mjs';
import { EXIT_CODES, exitCodeFor, formatError } from './lib/errors.mjs';
import { buildIndex, loadIndexRules, serializeIndex } from './lib/indexer.mjs';
import { buildGeneratedPages } from './lib/pages.mjs';
import { atomicWriteBatch } from './lib/writer.mjs';

export { ROOT };

/** Execute a full index generation and return the batch result. */
export function generateIndex(rootDir = ROOT, { generatedAt } = {}) {
  const rules = loadIndexRules(rootDir);
  const output = rules.output ?? {};
  const { index, errors } = buildIndex(rootDir, {
    rules,
    ...(generatedAt ? { generatedAt } : {}),
  });
  if (errors.length > 0) {
    const error = new Error(`Index build failed with ${errors.length} document error(s): ${errors[0]}`);
    error.details = errors;
    throw error;
  }
  const writes = [
    { path: output.indexJson ?? 'content/index.json', content: serializeIndex(index) },
    ...buildGeneratedPages(index, { output }),
  ];
  return { index, result: atomicWriteBatch(rootDir, writes) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    if (parsed.command !== 'index') {
      throw new Error('generate-index.mjs only supports the index command');
    }
    const { index, result } = generateIndex(ROOT);
    console.log(`Generated ${result.written.length} artifacts for ${index.articleCount} articles (${result.bytes} bytes)`);
    console.log(`Quarantined ${index.reviewSummary.quarantinedCount} document(s) for human review; no source content modified.`);
    process.exitCode = EXIT_CODES.OK;
  } catch (error) {
    console.error(formatError(error));
    process.exitCode = exitCodeFor(error);
  }
}
