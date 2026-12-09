#!/usr/bin/env node
// Zero-dependency lint: syntax check every file, and flag unused imports
// and leftover debug output. Exits non-zero on any problem.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dirs = ['src', 'bin', 'test', 'scripts'];
const files = [];
const walk = (d) => {
  for (const e of readdirSync(d)) {
    const full = join(d, e);
    if (statSync(full).isDirectory()) walk(full);
    else if (full.endsWith('.js')) files.push(full);
  }
};
for (const d of dirs) walk(join(root, d));

let problems = 0;
const report = (file, msg) => {
  problems++;
  console.error(`${relative(root, file)}: ${msg}`);
};

for (const file of files) {
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) report(file, `syntax error\n${check.stderr}`);
  const src = readFileSync(file, 'utf8');
  const body = src.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?$/gm, '');
  for (const m of src.matchAll(/^import\s+(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*(?:\*\s+as\s+(\w+))?\s*from\s+['"][^'"]+['"]/gm)) {
    const names = [];
    if (m[1]) names.push(m[1]);
    if (m[3]) names.push(m[3]);
    for (const part of (m[2] || '').split(',')) {
      const p = part.trim();
      if (!p) continue;
      names.push(p.includes(' as ') ? p.split(' as ')[1].trim() : p);
    }
    for (const n of names) {
      // A use is the bare name, not a property of the same name (x.join), though spread (...join) counts.
      if (!new RegExp(`(?<![\\w$])(?<!(?<!\\.\\.)\\.)${n}(?![\\w$])`).test(body)) report(file, `unused import "${n}"`);
    }
  }
  if (file.includes(`${'src'}`) && /\bconsole\.log\(/.test(src) && !file.endsWith('cli.js')) report(file, 'console.log left in source');
}

if (problems) {
  console.error(`\n${problems} problem(s)`);
  process.exit(1);
}
console.log(`lint: ${files.length} files OK`);
