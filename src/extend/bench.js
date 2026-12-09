import { join } from 'node:path';
import { readdirSync, cpSync, existsSync, mkdirSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readJSON, writeJSON, writeAtomic } from '../util/fs.js';
import { runSync, runCommand, which, run as exec } from '../util/exec.js';
import { PACKAGE_ROOT, VERSION } from '../version.js';
import { planInstall, applyInstall } from '../core/install.js';
import { loadConfig, saveConfig } from '../core/config.js';
import { planRun, executeRun } from '../run/engine.js';
import { claudeResult, parseClaudeLine } from '../run/providers/claude.js';
import { usd, fmtDuration } from '../util/tokens.js';

/**
 * Public scorecard. Each benchmark task is a tiny repo with a brief and
 * hidden tests the agent never sees. A task counts as solved only if the
 * hidden tests pass on the final code. The same tasks can run through
 * sigil and through plain `claude -p` (the baseline), so the comparison
 * is like for like. Nothing is published until you run it.
 */
export function benchTasks(dir = join(PACKAGE_ROOT, 'bench', 'tasks')) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'task.json')))
    .map((d) => ({ name: d.name, dir: join(dir, d.name), ...readJSON(join(dir, d.name, 'task.json')) }));
}

function prepareRepo(task) {
  const root = mkdtempSync(join(tmpdir(), `sigil-bench-${task.name}-`));
  cpSync(join(task.dir, 'repo'), root, { recursive: true });
  runSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  runSync('git', ['add', '-A'], { cwd: root });
  runSync('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'start'], { cwd: root });
  return root;
}

async function hiddenVerify(task, workdir) {
  const hidden = join(task.dir, 'hidden');
  if (existsSync(hidden)) {
    mkdirSync(join(workdir, 'test'), { recursive: true });
    cpSync(hidden, join(workdir, 'test'), { recursive: true });
  }
  const env = { ...process.env, CI: '1' };
  delete env.NODE_TEST_CONTEXT;
  const r = await runCommand(task.verify || 'npm test', { cwd: workdir, env, timeoutMs: 5 * 60_000 });
  return r.code === 0;
}

async function runSigil(task, provider, budgetUsd) {
  const root = prepareRepo(task);
  try {
    applyInstall(root, planInstall(root, { mcp: false, agents: true }));
    runSync('git', ['add', '-A'], { cwd: root });
    runSync('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'sigil'], { cwd: root });
    const cfg = loadConfig(root);
    cfg.provider = provider;
    cfg.mode = 'auto';
    saveConfig(root, cfg);
    const started = Date.now();
    const plan = await planRun(root, { brief: task.brief, planner: 'text', mode: 'auto', budgetUsd });
    const done = await executeRun(root, plan.id);
    let solved = false;
    if (['done', 'partial'].includes(done.status)) {
      runSync('git', ['checkout', '-q', done.resultBranch], { cwd: root });
      solved = await hiddenVerify(task, root);
    }
    return { task: task.name, mode: 'sigil', solved, status: done.status, costUsd: done.totals.costUsd, durationMs: Date.now() - started };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function runBaseline(task, budgetUsd) {
  const root = prepareRepo(task);
  try {
    const started = Date.now();
    let final = null;
    const res = await exec('claude', ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash(npm test),Bash(node --test)', '--max-budget-usd', String(budgetUsd)], {
      cwd: root,
      input: task.brief,
      timeoutMs: 20 * 60_000,
      onLine: (l) => {
        const ev = parseClaudeLine(l);
        if (ev?.kind === 'result') final = ev.raw;
      },
    });
    const out = claudeResult(final);
    const solved = await hiddenVerify(task, root);
    return { task: task.name, mode: 'baseline', solved, status: res.code === 0 ? 'done' : 'failed', costUsd: out.costUsd ?? 0, durationMs: Date.now() - started };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Run the benchmark.
 * @param {{ provider?: string, baseline?: boolean, filter?: string, budgetUsd?: number, outDir?: string, onProgress?: (s: string) => void }} opts
 */
export async function runBench({ provider = 'claude', baseline = true, filter = null, budgetUsd = 2, outDir = join(process.cwd(), 'bench-results'), onProgress } = {}) {
  const tasks = benchTasks().filter((t) => !filter || t.name.includes(filter));
  const results = [];
  for (const t of tasks) {
    onProgress?.(`sigil: ${t.name}`);
    results.push(await runSigil(t, provider, budgetUsd));
    if (baseline && provider === 'claude' && which('claude')) {
      onProgress?.(`baseline: ${t.name}`);
      results.push(await runBaseline(t, budgetUsd));
    }
  }
  const summarize = (mode) => {
    const rs = results.filter((r) => r.mode === mode);
    if (!rs.length) return null;
    const solved = rs.filter((r) => r.solved).length;
    const cost = rs.reduce((s, r) => s + (r.costUsd || 0), 0);
    return { tasks: rs.length, solved, successRate: solved / rs.length, totalCostUsd: cost, costPerSolvedUsd: solved ? cost / solved : null, totalMs: rs.reduce((s, r) => s + r.durationMs, 0) };
  };
  const report = { sigilVersion: VERSION, provider, ranAt: new Date().toISOString(), node: process.version, platform: process.platform, results, summary: { sigil: summarize('sigil'), baseline: summarize('baseline') } };
  mkdirSync(outDir, { recursive: true });
  const stamp = report.ranAt.replace(/[:.]/g, '-');
  writeJSON(join(outDir, `bench-${stamp}.json`), report);
  writeAtomic(join(outDir, `bench-${stamp}.md`), benchMarkdown(report));
  return report;
}

export function benchMarkdown(report) {
  const row = (label, s) => (s ? `| ${label} | ${s.solved}/${s.tasks} (${Math.round(s.successRate * 100)}%) | ${usd(s.totalCostUsd)} | ${s.costPerSolvedUsd != null ? usd(s.costPerSolvedUsd) : 'n/a'} | ${fmtDuration(s.totalMs)} |` : null);
  return [
    `# sigil scorecard`,
    '',
    `sigil ${report.sigilVersion} · provider ${report.provider} · ${report.ranAt} · ${report.platform} · Node ${report.node}`,
    '',
    '| Setup | Solved (hidden tests) | Total cost | Cost per solved task | Time |',
    '| --- | --- | --- | --- | --- |',
    row('sigil', report.summary.sigil),
    row('plain claude -p', report.summary.baseline),
    '',
    '| Task | Setup | Solved | Cost | Time |',
    '| --- | --- | --- | --- | --- |',
    ...report.results.map((r) => `| ${r.task} | ${r.mode} | ${r.solved ? 'yes' : 'no'} | ${usd(r.costUsd)} | ${fmtDuration(r.durationMs)} |`),
    '',
    'A task is solved only when hidden tests, never shown to the agent, pass on the final code. Reproduce with `sigil bench`.',
  ]
    .filter((l) => l !== null)
    .join('\n') + '\n';
}

