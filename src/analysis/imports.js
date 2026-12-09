import { join, extname, posix } from 'node:path';
import { readFileSync } from 'node:fs';
import { walkFiles } from '../util/fs.js';

const JS_EXT = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte'];
const CODE_EXT = new Set([...JS_EXT, '.py', '.go']);
const JS_IMPORT = /(?:import\s+(?:[^'"`;]*?\s+from\s+)?|export\s+[^'"`;]*?\s+from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"\n]+)['"]/g;
const PY_FROM = /^\s*from\s+([.\w]+)\s+import\s+/gm;
const PY_IMPORT = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm;
const GO_IMPORT = /import\s*(?:\(([\s\S]*?)\)|"([^"]+)")/g;

function readSafe(root, f) {
  try {
    const buf = readFileSync(join(root, f));
    if (buf.length > 1_000_000) return '';
    return buf.toString('utf8');
  } catch {
    return '';
  }
}

function resolveJs(fileSet, from, spec) {
  if (!spec.startsWith('.') && !spec.startsWith('/')) return null;
  const base = posix.normalize(posix.join(posix.dirname(from), spec));
  const candidates = [base];
  const ext = posix.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  for (const e of JS_EXT) candidates.push(stem + e, base + e);
  for (const e of JS_EXT) candidates.push(posix.join(base, 'index' + e));
  return candidates.find((c) => fileSet.has(c)) || null;
}

function resolvePy(fileSet, from, mod) {
  let parts;
  let baseDir = '';
  if (mod.startsWith('.')) {
    const dots = mod.match(/^\.+/)[0].length;
    baseDir = posix.dirname(from);
    for (let i = 1; i < dots; i++) baseDir = posix.dirname(baseDir);
    parts = mod.slice(dots).split('.').filter(Boolean);
  } else {
    parts = mod.split('.');
  }
  const rel = parts.join('/');
  const roots = mod.startsWith('.') ? [baseDir] : ['', 'src'];
  for (const r of roots) {
    const p = posix.join(r || '.', rel).replace(/^\.\//, '');
    for (const c of [p + '.py', posix.join(p, '__init__.py')]) if (fileSet.has(c)) return c;
  }
  return null;
}

function resolveGo(fileSet, filesByDir, modulePath, spec) {
  if (!modulePath || !spec.startsWith(modulePath)) return [];
  const dir = spec.slice(modulePath.length).replace(/^\//, '');
  return (filesByDir.get(dir) || []).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go'));
}

/**
 * Build a file-level import graph for JS/TS, Python and Go.
 * Only project-internal imports are resolved; packages are ignored.
 * @param {string} root
 * @param {string[]} [files]
 * @returns {{ edges: Map<string, Set<string>>, reverse: Map<string, Set<string>>, files: string[] }}
 */
export function importGraph(root, files = walkFiles(root)) {
  const code = files.filter((f) => CODE_EXT.has(extname(f).toLowerCase()));
  const fileSet = new Set(code);
  const filesByDir = new Map();
  for (const f of code) {
    const d = posix.dirname(f) === '.' ? '' : posix.dirname(f);
    if (!filesByDir.has(d)) filesByDir.set(d, []);
    filesByDir.get(d).push(f);
  }
  const goMod = readSafe(root, 'go.mod');
  const modulePath = goMod.match(/^module\s+(\S+)/m)?.[1] || null;
  const edges = new Map();
  const reverse = new Map();
  const add = (a, b) => {
    if (!b || a === b) return;
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a).add(b);
    if (!reverse.has(b)) reverse.set(b, new Set());
    reverse.get(b).add(a);
  };
  for (const f of code) {
    const text = readSafe(root, f);
    const ext = extname(f).toLowerCase();
    if (JS_EXT.includes(ext)) {
      JS_IMPORT.lastIndex = 0;
      let m;
      while ((m = JS_IMPORT.exec(text))) add(f, resolveJs(fileSet, f, m[1]));
    } else if (ext === '.py') {
      let m;
      PY_FROM.lastIndex = 0;
      while ((m = PY_FROM.exec(text))) add(f, resolvePy(fileSet, f, m[1]));
      PY_IMPORT.lastIndex = 0;
      while ((m = PY_IMPORT.exec(text))) for (const mod of m[1].split(',')) add(f, resolvePy(fileSet, f, mod.trim()));
    } else if (ext === '.go') {
      let m;
      GO_IMPORT.lastIndex = 0;
      while ((m = GO_IMPORT.exec(text))) {
        const specs = m[2] ? [m[2]] : [...(m[1] || '').matchAll(/"([^"]+)"/g)].map((x) => x[1]);
        for (const s of specs) for (const target of resolveGo(fileSet, filesByDir, modulePath, s)) add(f, target);
      }
    }
  }
  return { edges, reverse, files: code };
}

/** Files that import any of `targets`, directly or transitively (up to `depth`). */
export function dependentsOf(graph, targets, depth = 2) {
  const seen = new Set();
  let frontier = [...targets];
  for (let d = 0; d < depth && frontier.length; d++) {
    const next = [];
    for (const t of frontier) {
      for (const dep of graph.reverse.get(t) || []) {
        if (!seen.has(dep) && !targets.includes(dep)) {
          seen.add(dep);
          next.push(dep);
        }
      }
    }
    frontier = next;
  }
  return [...seen].sort();
}

export function isTestFile(f) {
  return /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$/.test(f);
}
