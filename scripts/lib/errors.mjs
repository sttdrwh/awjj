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
