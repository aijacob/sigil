import { join } from 'node:path';
import { mkdtempSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runSync } from './util/exec.js';
import { planInstall, applyInstall } from './core/install.js';
import { loadConfig, saveConfig } from './core/config.js';

/**
 * A self-contained demo project. It uses the scripted provider, so it
 * makes no AI calls and costs nothing: the "agent" replays prepared
 * edits, and everything else (worktrees, checks, the independent review
 * step, the claim checker, the security gate, receipts, the audit log)
 * runs for real.
 */
export function createDemo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sigil-demo-')));
  const w = (rel, content) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), content);
  };
  w('package.json', JSON.stringify({ name: 'sigil-demo', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  w('src/cart.js', 'export function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price;\n  return sum;\n}\n');
  w('test/cart.test.js', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\n\ntest('total adds prices', () => assert.equal(total([{ price: 2 }, { price: 3 }]), 5));\n");
  w('README.md', '# sigil demo shop\n');
  const git = (...a) => runSync('git', a, { cwd: root });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=demo', '-c', 'user.email=demo@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'demo shop');
  applyInstall(root, planInstall(root, { mcp: false }));
  const script = {
    rules: [
      { match: 'Review this change independently', structured: { verdict: 'approve', score: 8, summary: 'Correct, small and tested. Quantity defaults to 1, which matches existing callers.', findings: [{ severity: 'nit', file: 'src/cart.js', issue: 'Consider rejecting negative quantities.', fix: 'Throw a RangeError when quantity < 0.' }], ruleSuggestions: [] }, costUsd: 0.004 },
      {
        match: '# Task t1:',
        actions: [
          { write: 'src/cart.js', content: 'export function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price * (item.quantity ?? 1);\n  return sum;\n}\n' },
          { write: 'test/quantity.test.js', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\n\ntest('total respects quantity', () => assert.equal(total([{ price: 2, quantity: 3 }, { price: 1 }]), 7));\n" },
        ],
        structured: { status: 'done', summary: 'Updated src/cart.js so total() multiplies by quantity (default 1) and added tests.', claims: ['Updated src/cart.js', 'Added tests for quantity', 'All tests pass'], commandsRun: [{ command: 'npm test', exitCode: 0 }], decisions: [{ decision: 'Default quantity to 1', why: 'Existing callers pass items without a quantity.' }], lessons: ['Cart items may omit quantity; treat a missing quantity as 1.'] },
        costUsd: 0.03,
      },
      {
        match: '# Task t2:',
        actions: [{ write: 'docs/cart.md', content: '# Cart\n\n`total(items)` returns the sum of `price × quantity` for each item. `quantity` defaults to 1.\n' }],
        structured: { status: 'done', summary: 'Documented total() in docs/cart.md.', claims: ['Created docs/cart.md'], commandsRun: [] },
        costUsd: 0.01,
      },
    ],
  };
  writeFileSync(join(root, '.sigil', 'demo-script.json'), JSON.stringify(script, null, 2));
  const cfg = loadConfig(root);
  cfg.provider = 'scripted';
  cfg.providers.scripted = { file: '.sigil/demo-script.json' };
  cfg.mode = 'auto';
  saveConfig(root, cfg);
  git('add', '-A');
  git('-c', 'user.name=demo', '-c', 'user.email=demo@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'add sigil');
  return { root, brief: '- Support item quantity in cart totals\n- Document the cart total (after 1)' };
}
