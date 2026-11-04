/**
 * Typed errors and stable process exit codes for the content pipeline.
 *
 * Every pipeline failure carries a machine-readable `code` and a documented
 * `exitCode` so CLI callers can distinguish input, filesystem, and data errors.
 */
export const EXIT_CODES = Object.freeze({
  OK: 0,
  VALIDATION: 1,
  USAGE: 2,
  FILE_READ: 3,
  FRONTMATTER: 4,
  INVALID_PATH: 5,
  SLUG: 6,
  INDEX: 7,
});

/** Base class for all expected content pipeline failures. */
export class ContentError extends Error {
  constructor(message, { code = 'CONTENT_ERROR', exitCode = EXIT_CODES.VALIDATION, path = null, cause = undefined } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.code = code;
    this.exitCode = exitCode;
    this.path = path;
  }

  /** Compact structured representation suitable for JSON output. */
  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      exitCode: this.exitCode,
      ...(this.path ? { path: this.path } : {}),
    };
  }
}

/** Raised when a file cannot be read, is missing, or is not valid UTF-8. */
export class FileReadError extends ContentError {
  constructor(message, { path = null, cause = undefined } = {}) {
    super(message, { code: 'FILE_READ_ERROR', exitCode: EXIT_CODES.FILE_READ, path, cause });
  }
}

/** Raised when YAML frontmatter is malformed or lacks required fields. */
export class FrontmatterParseError extends ContentError {
  constructor(message, { path = null, line = null, cause = undefined } = {}) {
    super(message, { code: 'FRONTMATTER_PARSE_ERROR', exitCode: EXIT_CODES.FRONTMATTER, path, cause });
    this.line = line;
  }

  toJSON() {
    return {
      ...super.toJSON(),
      ...(this.line === null ? {} : { line: this.line }),
    };
  }
}

/** Raised when a path escapes the content root or is otherwise unsafe. */
export class InvalidPathError extends ContentError {
  constructor(message, { path = null, cause = undefined } = {}) {
    super(message, { code: 'INVALID_PATH_ERROR', exitCode: EXIT_CODES.INVALID_PATH, path, cause });
  }
}

/** Raised when a stable ASCII slug cannot be derived from metadata. */
export class SlugGenerationError extends ContentError {
  constructor(message, { path = null, cause = undefined } = {}) {
    super(message, { code: 'SLUG_GENERATION_ERROR', exitCode: EXIT_CODES.SLUG, path, cause });
  }
}

/** Raised when an index cannot be serialized or written. */
export class IndexSerializationError extends ContentError {
  constructor(message, { path = null, cause = undefined } = {}) {
    super(message, { code: 'INDEX_SERIALIZATION_ERROR', exitCode: EXIT_CODES.INDEX, path, cause });
  }
}

/** Raised when a document violates a declared content boundary rule. */
export class ValidationError extends ContentError {
  constructor(message, { code = 'VALIDATION_ERROR', path = null, line = null, field = null, cause = undefined } = {}) {
    super(message, { code, exitCode: EXIT_CODES.VALIDATION, path, cause });
    this.line = line;
    this.field = field;
  }

  toJSON() {
    return {
      ...super.toJSON(),
      ...(this.line === null ? {} : { line: this.line }),
      ...(this.field === null ? {} : { field: this.field }),
    };
  }
}

/** Raised when a file is empty, has BOM, CRLF, or invalid UTF-8 bytes. */
export class EncodingError extends ValidationError {
  constructor(message, { code = 'ENCODING_ERROR', path = null, line = null, cause = undefined } = {}) {
    super(message, { code, path, line, cause });
    this.exitCode = EXIT_CODES.FILE_READ;
  }
}

/** Raised for invalid or missing relative links. */
export class LinkValidationError extends ValidationError {
  constructor(message, { path = null, line = null, url = null, cause = undefined } = {}) {
    super(message, { code: 'LINK_VALIDATION_ERROR', path, line, field: 'links', cause });
    this.url = url;
  }

  toJSON() {
    return { ...super.toJSON(), ...(this.url === null ? {} : { url: this.url }) };
  }
}

/** Raised for invalid or duplicate slugs. */
export class SlugValidationError extends ValidationError {
  constructor(message, { path = null, line = null, slug = null, cause = undefined } = {}) {
    super(message, { code: 'SLUG_VALIDATION_ERROR', path, line, field: 'slug', cause });
    this.slug = slug;
  }
}

/** Raised for invalid CLI arguments or unknown commands. */
export class UsageError extends ContentError {
  constructor(message, { path = null, cause = undefined } = {}) {
    super(message, { code: 'USAGE_ERROR', exitCode: EXIT_CODES.USAGE, path, cause });
  }
}

/** Resolve the exit code for any thrown value. */
export function exitCodeFor(error) {
  if (error instanceof ContentError) return error.exitCode;
  return EXIT_CODES.VALIDATION;
}

/** Format an error for stderr, including structured location details for typed failures. */
export function formatError(error) {
  if (error instanceof ContentError) {
    const location = error.path ? ` (${error.path})` : '';
    const line = error.line !== undefined && error.line !== null ? `:${error.line}` : '';
    const field = error.field ? ` [${error.field}]` : '';
    return `${error.code}${location}${line}${field}: ${error.message}`;
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Format a diagnostic with a stable, machine-readable error code and location. */
export function formatDiagnostic(diagnostic) {
  const location = diagnostic.path ? ` (${diagnostic.path}` : ' (';
  const line = diagnostic.line ? `:${diagnostic.line}` : '';
  const field = diagnostic.field ? ` [${diagnostic.field}]` : '';
  return `${diagnostic.code}${location}${line})${field}: ${diagnostic.message}`;
}
