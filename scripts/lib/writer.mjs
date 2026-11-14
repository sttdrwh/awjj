/**
 * Atomic filesystem writes with rollback for generated artifacts.
 *
 * Each output is staged in a unique temporary file, fsynced, and committed by
 * renaming a backup of the previous artifact into place first. On any failure
 * the previous artifact is restored and every temporary file is removed.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ContentError, EXIT_CODES } from './errors.mjs';
import { normalizePath, safeJoin } from './paths.mjs';

/** Raised when an atomic write or batch commit cannot be completed safely. */
export class AtomicWriteError extends ContentError {
  constructor(message, { path: filePath = null, cause = undefined, rollbackErrors = [] } = {}) {
    super(message, { code: 'ATOMIC_WRITE_ERROR', exitCode: EXIT_CODES.INDEX, path: filePath, cause });
    this.rollbackErrors = rollbackErrors;
  }
}

function uniqueSuffix() {
  return `${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
}

function removeQuietly(filePath, errors = null) {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT' && errors) errors.push(`${filePath}: ${error.message}`);
    return false;
  }
}

function removeEmptyDirs(dirs, errors = null) {
  for (const dir of [...dirs].reverse()) {
    try {
      if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY' && errors) errors.push(`${dir}: ${error.message}`);
    }
  }
}

function collectCreatedDirs(root, parent) {
  const created = [];
  let current = parent;
  const rootResolved = path.resolve(root);
  while (current !== rootResolved && current.startsWith(rootResolved + path.sep)) {
    created.push(current);
    current = path.dirname(current);
  }
  return created;
}

/** Stage a single artifact in a unique sibling temporary file. */
function prepareTemp(rootDir, relativePath, content) {
  if (typeof content !== 'string' && !Buffer.isBuffer(content)) {
    throw new AtomicWriteError('Atomic write content must be a string or Buffer', { path: relativePath });
  }
  const target = safeJoin(rootDir, relativePath);
  const parent = path.dirname(target);
  const existed = fs.existsSync(parent);
  try {
    fs.mkdirSync(parent, { recursive: true });
  } catch (cause) {
    throw new AtomicWriteError(`Unable to create directory for: ${relativePath}`, { path: relativePath, cause });
  }
  const createdDirs = existed ? [] : collectCreatedDirs(rootDir, parent);
  const temp = `${target}.${uniqueSuffix()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
  } catch (cause) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore close failure during cleanup */ }
    }
    const rollbackErrors = [];
    removeQuietly(temp, rollbackErrors);
    removeEmptyDirs(createdDirs, rollbackErrors);
    throw new AtomicWriteError(`Unable to stage temporary file for: ${relativePath}`, {
      path: relativePath,
      cause,
      rollbackErrors,
    });
  }
  return {
    path: normalizePath(relativePath),
    target,
    temp,
    backup: null,
    bytes: Buffer.isBuffer(content) ? content.length : Buffer.byteLength(content, 'utf8'),
    createdDirs,
    existedBefore: fs.existsSync(target),
    committed: false,
  };
}

/** Commit one staged file, preserving an existing target via backup rename. */
function commitPrepared(item, { keepBackup = false, errors = null } = {}) {
  const backup = item.existedBefore ? `${item.target}.${uniqueSuffix()}.bak` : null;
  try {
    if (backup) fs.renameSync(item.target, backup);
    fs.renameSync(item.temp, item.target);
    item.committed = true;
    item.backup = backup;
    if (backup && !keepBackup) removeQuietly(backup, errors);
    return item;
  } catch (cause) {
    if (backup && !item.committed) {
      try {
        fs.renameSync(backup, item.target);
        removeQuietly(item.temp, errors);
      } catch (restoreError) {
        errors?.push(`Unable to restore ${item.path}: ${restoreError.message}`);
      }
    }
    throw new AtomicWriteError(`Unable to commit atomic write: ${item.path}`, { path: item.path, cause, rollbackErrors: errors ?? [] });
  }
}

function rollbackItems(items, errors = []) {
  for (const item of [...items].reverse()) {
    if (item.committed) {
      if (item.backup) {
        try {
          fs.renameSync(item.backup, item.target);
          item.backup = null;
        } catch (error) {
          errors.push(`Unable to restore ${item.path}: ${error.message}`);
        }
      } else {
        removeQuietly(item.target, errors);
      }
    } else {
      removeQuietly(item.temp, errors);
    }
  }
  const dirs = [...new Set(items.flatMap((item) => item.createdDirs))];
  removeEmptyDirs(dirs, errors);
  return errors;
}

/** Atomically write a single artifact, rolling back temporary files on failure. */
export function atomicWrite(rootDir, relativePath, content, { fsync = true } = {}) {
  if (fsync === false) {
    // The staged file is always fsynced for durability; option kept for API symmetry.
  }
  const item = prepareTemp(rootDir, relativePath, content);
  const errors = [];
  try {
    commitPrepared(item, { errors });
  } catch (cause) {
    rollbackItems([item], errors);
    throw new AtomicWriteError(cause.message, {
      path: relativePath,
      cause: cause.cause ?? cause,
      rollbackErrors: errors,
    });
  }
  return { path: item.path, bytes: item.bytes, replaced: item.existedBefore, tempRemoved: true, rollbackErrors: errors };
}

/** Atomically write a batch of artifacts, committing all or restoring all. */
export function atomicWriteBatch(rootDir, writes, { validate = null } = {}) {
  if (!Array.isArray(writes)) {
    throw new TypeError('atomicWriteBatch expects an array of { path, content } writes');
  }
  const seen = new Set();
  for (const write of writes) {
    if (!write || typeof write.path !== 'string') {
      throw new AtomicWriteError('Each batch entry requires a relative path', { path: String(write?.path ?? '') });
    }
    const normalized = normalizePath(write.path);
    if (seen.has(normalized)) {
      throw new AtomicWriteError(`Duplicate path in atomic batch: ${normalized}`, { path: normalized });
    }
    seen.add(normalized);
    if (validate) validate(normalized, write.content);
  }
  const prepared = [];
  const rollbackErrors = [];
  try {
    for (const write of writes) {
      prepared.push(prepareTemp(rootDir, write.path, write.content));
    }
    for (const item of prepared) {
      commitPrepared(item, { keepBackup: true, errors: rollbackErrors });
    }
  } catch (cause) {
    rollbackItems(prepared, rollbackErrors);
    throw new AtomicWriteError(cause.message, {
      path: cause.path ?? null,
      cause: cause.cause ?? cause,
      rollbackErrors,
    });
  }
  for (const item of prepared) {
    if (item.backup) removeQuietly(item.backup, rollbackErrors);
  }
  return {
    written: prepared.map((item) => ({ path: item.path, bytes: item.bytes, replaced: item.existedBefore })),
    bytes: prepared.reduce((sum, item) => sum + item.bytes, 0),
    rollbackErrors,
  };
}

/** Deterministically serialize a value as newline-terminated JSON. */
export function serializeJson(value) {
  try {
    return `${JSON.stringify(value, null, 2)}\n`;
  } catch (cause) {
    throw new AtomicWriteError('Unable to serialize JSON payload', { cause });
  }
}
