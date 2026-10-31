/**
 * Safe root-relative path construction and validation for the content pipeline.
 *
 * All filesystem access goes through these helpers so that untrusted metadata
 * (frontmatter slugs, migration maps) can never escape the content root.
 */
import fs from 'node:fs';
import path from 'node:path';
import { InvalidPathError } from './errors.mjs';

/** Normalize a stored relative path to POSIX form without leading "./". */
export function normalizePath(input) {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new InvalidPathError('normalizePath expects a non-empty string');
  }
  const cleaned = input.trim().replace(/\\/gu, '/').replace(/^\.\//u, '');
  return cleaned.replace(/\/+/gu, '/').replace(/\/+$/u, '');
}

/** Convert a POSIX-style relative path to a native path. */
export function posixToNative(relativePath) {
  return normalizePath(relativePath).split('/').join(path.sep);
}

/**
 * Join a root directory with one or more relative segments, refusing absolute
 * paths, drive letters, NUL bytes, and traversal segments that escape root.
 */
