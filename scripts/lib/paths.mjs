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
export function safeJoin(rootDir, ...segments) {
  if (typeof rootDir !== 'string' || rootDir.trim() === '') {
    throw new InvalidPathError('safeJoin expects a non-empty root directory');
  }
  if (segments.length === 0) {
    throw new InvalidPathError('safeJoin requires at least one relative segment');
  }
  const root = path.resolve(rootDir);
  const joined = segments.map((segment) => {
    if (typeof segment !== 'string' || segment.trim() === '') {
      throw new InvalidPathError('safeJoin segments must be non-empty strings');
    }
    if (segment.includes('\0')) {
      throw new InvalidPathError('Path segment contains a NUL byte', { path: segment });
    }
    const normalized = segment.replace(/\\/gu, '/');
    if (path.posix.isAbsolute(normalized) || /^[a-z]:/iu.test(normalized)) {
      throw new InvalidPathError(`Absolute path is not allowed: ${segment}`, { path: segment });
    }
    for (const part of normalized.split('/')) {
      if (part === '..') {
        throw new InvalidPathError(`Path traversal is not allowed: ${segment}`, { path: segment });
      }
    }
    return segment;
  });
  const target = path.resolve(root, ...joined);
  const relative = path.relative(root, target);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new InvalidPathError(`Resolved path escapes root: ${segments.join('/')}`, { path: segments.join('/') });
  }
  return target;
}

/** Verify that a relative path stays inside root and return its POSIX form. */
export function assertRelativePath(rootDir, relativePath, { allowMissing = false } = {}) {
  const target = safeJoin(rootDir, relativePath);
  if (!allowMissing && !fs.existsSync(target)) {
    throw new InvalidPathError(`Path does not exist: ${relativePath}`, { path: relativePath });
  }
  return normalizePath(relativePath);
}
