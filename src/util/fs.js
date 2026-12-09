import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  appendFileSync,
  readdirSync,
  statSync,
  rmSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { randomBytes } from 'node:crypto';

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Write a file atomically: write a temp file beside it, then rename. */
export function writeAtomic(file, data) {
  ensureDir(dirname(file));
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, data);
  try {
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function readText(file, fallback = null) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

export function readJSON(file, fallback = null) {
  const text = readText(file);
  if (text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function writeJSON(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

export function appendJSONL(file, value) {
  ensureDir(dirname(file));
  appendFileSync(file, JSON.stringify(value) + '\n');
}

/**
 * Read a JSON Lines file. Corrupt lines are skipped and counted rather
 * than crashing, so a torn write never takes the whole store down.
 * @returns {{ items: any[], corrupt: number }}
 */
export function readJSONLDetailed(file) {
  const text = readText(file, '');
  const items = [];
  let corrupt = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      items.push(JSON.parse(line));
    } catch {
      corrupt++;
    }
  }
  return { items, corrupt };
}

export function readJSONL(file) {
  return readJSONLDetailed(file).items;
}

export function writeJSONL(file, items) {
  writeAtomic(file, items.map((i) => JSON.stringify(i)).join('\n') + (items.length ? '\n' : ''));
}

const DEFAULT_IGNORES = new Set([
  '.git',
  'node_modules',
  '.sigil',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'vendor',
  '.idea',
  '.vscode',
  '.turbo',
  '.cache',
]);

/**
 * Walk a directory and return POSIX-style relative file paths.
 * Symlinks are not followed, so a link can never pull files from
 * outside the project into scans or context.
 */
export function walkFiles(root, { maxFiles = 20000, ignore = DEFAULT_IGNORES } = {}) {
  const out = [];
  const stack = [root];
  while (stack.length && out.length < maxFiles) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? 1 : -1));
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!ignore.has(e.name)) stack.push(full);
      } else if (e.isFile()) {
        out.push(toPosix(relative(root, full)));
        if (out.length >= maxFiles) break;
      }
    }
  }
  return out.sort();
}

export function toPosix(p) {
  return p.split(sep).join('/');
}

export function fileSize(file) {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

export function exists(p) {
  return existsSync(p);
}

/** True when a buffer looks like binary content. */
export function isProbablyBinary(buf) {
  const len = Math.min(buf.length, 8000);
  for (let i = 0; i < len; i++) if (buf[i] === 0) return true;
  return false;
}
