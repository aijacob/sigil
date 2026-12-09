import { realpathSync, existsSync } from 'node:fs';
import { resolve, dirname, relative, isAbsolute, parse } from 'node:path';
import { SigilError } from './errors.js';

/**
 * Resolve the real path of `p`, following symlinks for every part that
 * exists. Parts that do not exist yet are appended unchanged, so a path
 * for a file about to be created still resolves through any linked parent.
 */
function realpathDeep(p) {
  let current = p;
  const tail = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    tail.unshift(current.slice(parent.length).replace(/^[\\/]+/, ''));
    current = parent;
  }
  let real = existsSync(current) ? realpathSync(current) : current;
  for (const part of tail) real = resolve(real, part);
  return real;
}

/** True when `target` is `root` itself or inside it. */
export function isInside(root, target) {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && parse(rel).root === '');
}

/**
 * Confine a path to a root folder. Resolves `..`, absolute paths and
 * symlinks before checking, and rejects null bytes. Every file read or
 * write that takes a path from an agent, a tool or the network goes
 * through here.
 * @param {string} root
 * @param {string} p
 * @returns {string} The absolute, real path inside root.
 */
export function confine(root, p) {
  if (typeof p !== 'string' || p.length === 0) {
    throw new SigilError('PATH_INVALID', 'Path must be a non-empty string.');
  }
  if (p.includes('\0')) {
    throw new SigilError('PATH_INVALID', 'Path contains a null byte.');
  }
  const realRoot = realpathDeep(resolve(root));
  const candidate = realpathDeep(resolve(realRoot, p));
  if (!isInside(realRoot, candidate)) {
    throw new SigilError('PATH_ESCAPE', `Path escapes the project folder: ${p}`, { root: realRoot, path: p });
  }
  return candidate;
}

/** Non-throwing variant of confine. */
export function tryConfine(root, p) {
  try {
    return confine(root, p);
  } catch {
    return null;
  }
}
