import { mkdtempSync, writeFileSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';

export function tmp(prefix = 'sigil-test-') {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function write(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

export function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

/** A small Node project in a fresh git repo, with a passing test suite. */
export function sampleRepo() {
  const root = tmp('sigil-repo-');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, 'package.json', JSON.stringify({ name: 'sample', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2));
  write(root, 'src/math.js', 'export function add(a, b) {\n  return a + b;\n}\n');
  write(root, 'src/auth/login.js', "import { add } from '../math.js';\nexport function login(u) {\n  return Boolean(u) && add(1, 1) === 2;\n}\n");
  write(root, 'test/math.test.js', "import test from 'node:test';\nimport assert from 'node:assert';\nimport { add } from '../src/math.js';\ntest('add', () => assert.equal(add(2, 2), 4));\n");
  write(root, 'README.md', '# sample\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  return root;
}

export function cleanup(...dirs) {
  // Retries cover Windows, where a just-exited child can hold a handle for a moment.
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
