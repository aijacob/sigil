import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { sampleRepo, tmp, cleanup, git } from './helpers.js';
import { planInstall, applyInstall } from '../src/core/install.js';
import { loadConfig, saveConfig } from '../src/core/config.js';
import { planRun, executeRun, approve } from '../src/run/engine.js';
import { loadRun, readEvents } from '../src/core/state.js';
import { verifyAudit } from '../src/security/audit.js';
import { verifyReceiptIntegrity } from '../src/verify/receipts.js';
import { readJSON } from '../src/util/fs.js';

const REVIEW_OK = { match: 'Review this change independently', structured: { verdict: 'approve', score: 9, summary: 'Looks correct and tested.', findings: [], ruleSuggestions: [] }, costUsd: 0.01 };

function setup(rules, cfgPatch = {}) {
  const root = sampleRepo();
  const home = tmp('sigil-home-');
  process.env.SIGIL_HOME = home;
  applyInstall(root, planInstall(root, { mcp: false }));
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'add sigil');
  const cfg = loadConfig(root);
  cfg.provider = 'scripted';
  cfg.providers.scripted = { file: '.sigil/script.json' };
  Object.assign(cfg, cfgPatch);
  saveConfig(root, cfg);
  writeFileSync(join(root, '.sigil/script.json'), JSON.stringify({ rules }));
  return { root, home };
}

test('a run plans, executes, verifies, reviews and merges into its result branch', async () => {
  const { root, home } = setup([
    REVIEW_OK,
    {
      match: '# Task t1:',
      actions: [
        { write: 'src/sub.js', content: 'export function sub(a, b) {\n  return a - b;\n}\n' },
        { write: 'test/sub.test.js', content: "import test from 'node:test';\nimport assert from 'node:assert';\nimport { sub } from '../src/sub.js';\ntest('sub', () => assert.equal(sub(5, 3), 2));\n" },
      ],
      structured: { status: 'done', summary: 'Added sub() in src/sub.js with tests.', claims: ['Added tests for sub', 'Created src/sub.js', 'All tests pass'], commandsRun: [{ command: 'npm test', exitCode: 0 }] },
      costUsd: 0.05,
    },
  ]);
  const run = await planRun(root, { brief: 'Add a sub function to math utilities', planner: 'text', mode: 'ask' });
  assert.equal(run.status, 'planned');
  assert.equal(run.approved, false);
  await assert.rejects(() => executeRun(root, run.id), /waiting for approval/);
  approve(root, run.id);
  const done = await executeRun(root, run.id);
  assert.equal(done.status, 'done', JSON.stringify(done.tasks));
  const t1 = done.tasks.t1;
  assert.equal(t1.status, 'done');
  assert.equal(t1.reviewScore, 9);
  assert.ok(t1.checksPassed);
  // The person's branch is untouched; the result branch has the work.
  assert.equal(existsSync(join(root, 'src/sub.js')), false);
  const files = git(root, 'show', '--name-only', '--format=', done.resultBranch);
  assert.ok(git(root, 'log', '--format=%s', done.resultBranch).includes('sigil: merge t1'));
  assert.ok(files !== null);
  const receipt = readJSON(join(root, '.sigil/runs', run.id, 'receipts/t1.json'));
  assert.equal(receipt.status, 'done');
  assert.ok(verifyReceiptIntegrity(receipt));
  assert.equal(receipt.claims.contradicted.length, 0);
  assert.ok(receipt.claims.verified.length >= 2);
  assert.ok(existsSync(join(root, '.sigil/runs', run.id, 'receipts/run.html')));
  assert.ok(verifyAudit(root).ok);
  const types = readEvents(root, run.id).map((e) => e.type);
  for (const t of ['run.planned', 'run.started', 'task.started', 'checkpoint', 'task.done', 'run.finished']) assert.ok(types.includes(t), t);
  cleanup(root, home);
});

test('claim checker blocks a task whose report contradicts the evidence', async () => {
  const { root, home } = setup([
    REVIEW_OK,
    {
      match: '# Task t1:',
      actions: [{ write: 'src/extra.js', content: 'export const x = 1;\n' }],
      structured: { status: 'done', summary: 'Added tests for extra.', claims: ['Added tests for the new module'], commandsRun: [] },
    },
  ]);
  const run = await planRun(root, { brief: 'Add extra constant', planner: 'text', mode: 'auto' });
  const done = await executeRun(root, run.id);
  assert.equal(done.tasks.t1.status, 'failed');
  assert.match(done.tasks.t1.note, /claims contradicted/);
  cleanup(root, home);
});

test('failing checks block the task after a retry', async () => {
  const { root, home } = setup([
    REVIEW_OK,
    { match: '# Task t1:', actions: [{ write: 'test/bad.test.js', content: "import test from 'node:test';\nimport assert from 'node:assert';\ntest('bad', () => assert.equal(1, 2));\n" }], structured: { status: 'done', summary: 'Added a test.', claims: [], commandsRun: [] } },
  ], { verify: { reviewer: true, claimCheck: true, flakyReruns: 0, blockOnRed: true, retries: 1 } });
  const run = await planRun(root, { brief: 'Add a test', planner: 'text', mode: 'auto' });
  const done = await executeRun(root, run.id);
  assert.equal(done.tasks.t1.status, 'failed');
  assert.match(done.tasks.t1.note, /checks failed/);
  assert.ok(readEvents(root, run.id).some((e) => e.type === 'task.retry'));
  cleanup(root, home);
});

test('loop guard stops a looping agent and asks a question', async () => {
  const { root, home } = setup([{ match: '# Task t1:', loop: true }]);
  const run = await planRun(root, { brief: 'Do something loopy', planner: 'text', mode: 'auto' });
  const done = await executeRun(root, run.id);
  assert.equal(done.tasks.t1.status, 'stuck');
  assert.match(done.tasks.t1.question, /repeated the same Read call/);
  cleanup(root, home);
});

test('security gate blocks a diff that adds a secret', async () => {
  const { root, home } = setup([
    REVIEW_OK,
    { match: '# Task t1:', actions: [{ write: 'src/config.js', content: `export const key = "AKIA${'A'.repeat(16)}";\n` }], structured: { status: 'done', summary: 'Added config.', claims: [], commandsRun: [] } },
  ]);
  const run = await planRun(root, { brief: 'Add config module', planner: 'text', mode: 'auto' });
  const done = await executeRun(root, run.id);
  assert.equal(done.tasks.t1.status, 'failed');
  assert.match(done.tasks.t1.note, /security gate/);
  cleanup(root, home);
});

test('risky tasks wait for approval even in auto mode, and dependencies run in order', async () => {
  const { root, home } = setup([
    REVIEW_OK,
    { match: '# Task t1:', actions: [{ write: 'src/a.js', content: 'export const a = 1;\n' }], structured: { status: 'done', summary: 'Added src/a.js.', claims: ['Created src/a.js'], commandsRun: [] } },
    { match: '# Task t2:', actions: [{ write: 'src/auth/session.js', content: "import { a } from '../a.js';\nexport const s = a;\n" }], structured: { status: 'done', summary: 'Added session.', claims: [], commandsRun: [] } },
  ]);
  const run = await planRun(root, { brief: '- Add module a\n- Update login session handling (after 1)', planner: 'text', mode: 'auto' });
  assert.deepEqual(run.plan.tasks[1].deps, ['t1']);
  assert.ok(run.plan.tasks[1].needsApproval.includes('auth'));
  let state = await executeRun(root, run.id);
  assert.equal(state.tasks.t1.status, 'done');
  assert.equal(state.tasks.t2.status, 'needs_approval');
  assert.equal(state.status, 'waiting');
  approve(root, run.id, { taskIds: ['t2'] });
  state = await executeRun(root, run.id);
  assert.equal(state.tasks.t2.status, 'done');
  assert.equal(state.status, 'done');
  assert.equal(loadRun(root, run.id).tasks.t2.approvedBy, 'user');
  cleanup(root, home);
});

test('tournament mode runs variants and merges the best one', async () => {
  const { root, home } = setup([
    REVIEW_OK,
    { match: 'smallest change', actions: [{ write: 'src/v.js', content: 'export const v = 1;\n' }], structured: { status: 'done', summary: 'Small version in src/v.js.', claims: [], commandsRun: [] }, costUsd: 0.02 },
    { match: 'clarity and robustness', actions: [{ write: 'src/v.js', content: 'export const v = 2;\n' }], structured: { status: 'done', summary: 'Robust version in src/v.js.', claims: [], commandsRun: [] }, costUsd: 0.2 },
  ]);
  const run = await planRun(root, { brief: 'Add constant v', planner: 'text', mode: 'auto', tournament: 2 });
  const done = await executeRun(root, run.id);
  assert.equal(done.tasks.t1.status, 'done');
  assert.equal(done.tasks.t1.tournament.length, 2);
  assert.match(git(root, 'show', `${done.resultBranch}:src/v.js`), /v = 1/, 'cheaper equally good variant wins');
  cleanup(root, home);
});
