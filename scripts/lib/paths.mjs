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
