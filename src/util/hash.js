import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** @param {string | Buffer} data */
export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** @param {string} file */
export function sha256File(file) {
  return sha256(readFileSync(file));
}

/** Short random hex string, cryptographically random. */
export function nonce(bytes = 8) {
  return randomBytes(bytes).toString('hex');
}

/**
 * Deterministic JSON serialisation with sorted keys, so hashes of
 * equivalent objects match regardless of key insertion order.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJSON(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJSON(value[k])).join(',') + '}';
}
