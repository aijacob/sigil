import { randomBytes } from 'node:crypto';
import { SigilError } from './errors.js';

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Create a sortable, collision-resistant id such as "run-lq3k2x-9f2a1c".
 * @param {string} prefix
 */
export function newId(prefix) {
  const time = Date.now().toString(36);
  const rand = randomBytes(4).toString('hex');
  return `${prefix}-${time}-${rand}`;
}

/** True when the id is safe to use as a file name and object key. */
export function isValidId(id) {
  return typeof id === 'string' && ID_RE.test(id) && !FORBIDDEN_KEYS.has(id) && !id.includes('..');
}

/**
 * Throw unless the id is safe. Ids reach file paths and lookup tables,
 * so this blocks path traversal and prototype pollution in one place.
 * @param {unknown} id
 * @param {string} [what]
 * @returns {string}
 */
export function assertId(id, what = 'id') {
  if (!isValidId(id)) {
    throw new SigilError('INVALID_ID', `Invalid ${what}: ${JSON.stringify(id)}. Use lowercase letters, digits, dot, dash or underscore.`);
  }
  return /** @type {string} */ (id);
}

/** Turn free text into a safe slug for branch and file names. */
export function slugify(text, max = 40) {
  const slug = String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug || 'task';
}

/** Safe object key check used wherever user data becomes a key. */
export function isSafeKey(key) {
  return typeof key === 'string' && key.length > 0 && !FORBIDDEN_KEYS.has(key);
}

/** A null-prototype dictionary, immune to prototype pollution. */
export function dict() {
  return Object.create(null);
}
