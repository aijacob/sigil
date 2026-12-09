import { join } from 'node:path';
import { existsSync } from 'node:fs';
import * as git from '../core/git.js';
import { loadRun, saveRun, listRuns, readEvents, logEvent, TERMINAL_RUN, briefTitle } from '../core/state.js';
import { loadPolicy } from '../security/policy.js';
import { matchGlob } from '../util/glob.js';
import { audit } from '../security/audit.js';
import { SigilError } from '../util/errors.js';
import { run as exec, which } from '../util/exec.js';
import { readText } from '../util/fs.js';
import { receiptPaths } from '../verify/receipts.js';
import { planRun } from './engine.js';
import { usd, fmtDuration } from '../util/tokens.js';

/**
 * Merge a finished run's result branch into the current branch.
 * Refuses on protected branches unless allowed, and on uncommitted
 * changes, so a merge can never clobber work in progress.
 */
export function mergeRun(root, runId, { allowProtected = false } = {}) {
  const run = loadRun(root, runId);
  if (!['done', 'partial'].includes(run.status)) throw new SigilError('RUN_NOT_READY', `Run ${runId} is ${run.status}; only done or partial runs can be merged.`);
  if (run.merged) throw new SigilError('ALREADY_MERGED', `Run ${runId} was already merged into ${run.merged.branch} (${run.merged.sha.slice(0, 12)}).`);
  const branch = git.currentBranch(root);
  const policy = loadPolicy(root);
  if (!allowProtected && policy.protectedBranches.some((p) => matchGlob(p, branch))) {
    throw new SigilError('PROTECTED_BRANCH', `${branch} is a protected branch. Open a pull request with \`sigil pr ${runId}\`, or merge with --yes if you are sure.`);
  }
  const dirty = git.dirtyFiles(root);
  if (dirty.length) throw new SigilError('DIRTY_TREE', `You have uncommitted changes (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', …' : ''}). Commit or stash them first.`);
  const m = git.mergeBranch(root, run.resultBranch, `sigil: merge run ${runId}\n\n${run.brief.slice(0, 500)}`);
  if (!m.ok) {
    git.abortMerge(root);
    throw new SigilError('MERGE_CONFLICT', `Merging ${run.resultBranch} into ${branch} conflicts in: ${m.conflicts.join(', ')}. Nothing was changed.`);
  }
  const sha = git.headSha(root);
  run.merged = { branch, sha, at: new Date().toISOString() };
  saveRun(root, run);
  logEvent(root, runId, 'run.merged', { branch, sha });
  audit(root, 'user', 'run.merge', { runId, branch, sha });
  return run.merged;
}

/**
 * Roll back a run. If it was merged, a revert commit undoes it (history is
 * kept, nothing is force-pushed). With a task id, only that task's merge
 * is reverted on the run's result branch.
 */
export function rollbackRun(root, runId, { taskId = null } = {}) {
  const run = loadRun(root, runId);
  if (taskId) {
    const st = run.tasks[taskId];
    if (!st?.mergeSha) throw new SigilError('NOT_MERGED', `Task ${taskId} has no merge to roll back.`);
    if (run.merged) throw new SigilError('ALREADY_MERGED', 'The run is already merged into your branch; roll back the whole run instead.');
    const dir = join(git.worktreeBase(root), runId, '_rollback');
    if (existsSync(dir)) git.removeWorktree(root, dir);
    git.addWorktree(root, dir, run.resultBranch, run.base.sha);
    try {
      const r = git.revertMerge(dir, st.mergeSha);
      if (!r.ok) throw new SigilError('REVERT_CONFLICT', `Reverting ${taskId} conflicts with later tasks: ${r.output}`);
      st.status = 'cancelled';
      st.note = 'rolled back by a person';
      run.resultSha = git.headSha(dir);
    } finally {
      git.removeWorktree(root, dir);
    }
    saveRun(root, run);
    logEvent(root, runId, 'task.rolled_back', { taskId });
    audit(root, 'user', 'task.rollback', { runId, taskId });
    return { reverted: taskId };
  }
  if (run.merged) {
    const dirty = git.dirtyFiles(root);
    if (dirty.length) throw new SigilError('DIRTY_TREE', 'Commit or stash your changes before rolling back.');
    const r = git.revertMerge(root, run.merged.sha);
    if (!r.ok) throw new SigilError('REVERT_CONFLICT', `Could not revert cleanly: ${r.output}`);
    run.rolledBack = { at: new Date().toISOString(), sha: git.headSha(root) };
    saveRun(root, run);
    logEvent(root, runId, 'run.rolled_back', run.rolledBack);
    audit(root, 'user', 'run.rollback', { runId, revertSha: run.rolledBack.sha });
    return { reverted: 'merge', sha: run.rolledBack.sha };
  }
  const removed = cleanRun(root, runId, { includeResult: true });
  run.status = 'cancelled';
  saveRun(root, run);
  audit(root, 'user', 'run.rollback', { runId, removed });
  return { reverted: 'branches', removed };
}

/** Delete a run's task branches and worktrees. */
export function cleanRun(root, runId, { includeResult = false } = {}) {
  const base = join(git.worktreeBase(root), runId);
  const run = loadRun(root, runId);
  for (const st of Object.values(run.tasks)) for (const wt of st.worktrees || []) git.removeWorktree(root, wt);
  git.removeWorktree(root, join(base, '_result'));
  const removed = [];
  for (const b of git.listBranches(root, `sigil/${runId}/*`)) {
    if (!includeResult && b === run.resultBranch) continue;
    if (git.deleteBranch(root, b)) removed.push(b);
  }
  return removed;
}

/** Push the result branch and open a pull request with the run receipt as its body. */
export async function prRun(root, runId, { draft = false, title = null } = {}) {
  const run = loadRun(root, runId);
  if (!['done', 'partial'].includes(run.status)) throw new SigilError('RUN_NOT_READY', `Run ${runId} is ${run.status}.`);
  if (!which('gh')) throw new SigilError('GH_MISSING', 'The GitHub CLI (gh) is needed to open pull requests. Install it and run `gh auth login`.');
  if (!git.remoteUrl(root)) throw new SigilError('NO_REMOTE', 'This repository has no "origin" remote.');
  const push = await exec('git', ['push', '-u', 'origin', `${run.resultBranch}:${run.resultBranch}`], { cwd: root, timeoutMs: 120_000 });
  if (push.code !== 0) throw new SigilError('PUSH_FAILED', `git push failed: ${(push.stderr || push.stdout).trim().slice(0, 1000)}`);
  const receipt = readText(receiptPaths(root, runId, 'run').md, '') || run.brief;
  const body = `${receipt.slice(0, 60000)}\n\n_Opened by sigil. Per-task receipts are in .sigil/runs/${runId}/receipts on the machine that ran it._`;
  const policy = loadPolicy(root);
  const args = ['pr', 'create', '--base', run.base.branch, '--head', run.resultBranch, '--title', (title || run.plan.tasks[0]?.title || run.brief).slice(0, 120), '--body', body];
  if (draft) args.push('--draft');
  for (const r of policy.reviewers || []) args.push('--reviewer', r);
  const res = await exec('gh', args, { cwd: root, timeoutMs: 120_000 });
  if (res.code !== 0) throw new SigilError('PR_FAILED', `gh pr create failed: ${(res.stderr || res.stdout).trim().slice(0, 1000)}`);
  const url = res.stdout.trim().split('\n').pop();
  run.pr = { url, at: new Date().toISOString() };
  saveRun(root, run);
  audit(root, 'user', 'run.pr', { runId, url });
  return run.pr;
}

/** Plain-English account of a run, built from its recorded state (no model involved). */
export function explainRun(root, runId) {
  const run = loadRun(root, runId);
  const lines = [];
  const tasks = run.plan.tasks;
  lines.push(`You asked: "${briefTitle(run.brief)}"${tasks.length > 1 ? ` and ${tasks.length - 1} more item(s)` : ''}.`);
  lines.push(`Sigil split this into ${tasks.length} task${tasks.length === 1 ? '' : 's'} (planned by ${run.plan.planner}), estimated at ${usd(run.estimate?.expected)} (range ${usd(run.estimate?.low)} to ${usd(run.estimate?.high)}).`);
  if (run.plan.conflicts?.length) lines.push(`To avoid merge conflicts it ran ${run.plan.conflicts.map((c) => `${c.b} after ${c.a}`).join(', ')}, because they edit the same files.`);
  if (run.budget?.autopilotChanges?.length) lines.push(`To fit the budget it made these changes: ${run.budget.autopilotChanges.join('; ')}.`);
  for (const t of tasks) {
    const st = run.tasks[t.id];
    let s = `${t.id} "${t.title}": ${st.status}.`;
    if (st.model) s += ` Handled by ${st.provider || 'the agent'} (${st.model})`;
    if (st.model && st.costUsd != null) s += ` for ${usd(st.costUsd)}`;
    if (st.model && st.startedAt && st.finishedAt) s += ` in ${fmtDuration(Date.parse(st.finishedAt) - Date.parse(st.startedAt))}`;
    if (st.model) s += '.';
    if (st.checksPassed === true) s += ' The project checks passed.';
    if (st.checksPassed === false) s += ' The project checks failed.';
    if (st.reviewScore != null) s += ` The independent reviewer scored it ${st.reviewScore}/10.`;
    if (st.tournament) s += ` ${st.tournament.length} variants competed; variant ${st.tournament.reduce((a, b) => (b.score > a.score ? b : a)).variant} won.`;
    if (st.note) s += ` Note: ${st.note}.`;
    if (st.question) s += ` It is asking: ${st.question}`;
    lines.push(s);
  }
  lines.push(`Overall the run is ${run.status} and has cost ${usd(run.totals?.costUsd)} so far.`);
  if (run.finalChecks) lines.push(run.finalChecks.passed ? 'The combined result passes all project checks.' : 'The combined result does not pass every project check; see the run receipt.');
  if (run.regressions?.length) lines.push(`Compared with the previous run: ${run.regressions.join('; ')}.`);
  if (run.merged) lines.push(`It was merged into ${run.merged.branch}.`);
  else if (['done', 'partial'].includes(run.status)) lines.push(`The work is on branch ${run.resultBranch}. Merge it with \`sigil merge ${run.id}\` or open a PR with \`sigil pr ${run.id}\`.`);
  return lines.join('\n');
}

/** Time travel: every recorded event of a run, oldest first. */
export function replay(root, runId) {
  return readEvents(root, runId);
}

/**
 * Fork a run from any checkpoint: start a new run whose base is that
 * snapshot, with the unfinished tasks (or a new brief).
 */
export async function forkRun(root, runId, { at, brief = null, mode } = {}) {
  const run = loadRun(root, runId);
  const checkpoints = Object.entries(run.tasks).flatMap(([taskId, st]) => (st.checkpoints || []).map((c) => ({ taskId, ...c })));
  let baseSha = run.base.sha;
  if (at) {
    const cp = checkpoints.find((c) => c.sha.startsWith(at));
    if (!cp && !/^[0-9a-f]{7,40}$/.test(at)) throw new SigilError('NOT_FOUND', `No checkpoint ${at} in ${runId}. List them with \`sigil replay ${runId}\`.`);
    baseSha = git.revParse(root, cp ? cp.sha : at);
  }
  let tasks = null;
  if (!brief) {
    const remaining = run.plan.tasks.filter((t) => run.tasks[t.id].status !== 'done');
    if (!remaining.length) throw new SigilError('NOTHING_TO_FORK', 'Every task in this run is done. Pass a new brief to fork with different work.');
    const keep = new Set(remaining.map((t) => t.id));
    tasks = remaining.map((t) => ({ id: t.id, title: t.title, description: t.description, type: t.type, complexity: t.complexity, files: t.files, acceptance: t.acceptance, deps: t.deps.filter((d) => keep.has(d)), specFirst: t.specFirst }));
  }
  const forked = await planRun(root, { brief: brief || run.brief, tasks, baseRef: baseSha, mode, source: `fork of ${runId}`, meta: { forkOf: runId, at: baseSha } });
  logEvent(root, runId, 'run.forked', { into: forked.id, at: baseSha });
  return forked;
}

/** Compare two runs side by side. */
export function compareRuns(root, a, b) {
  const ra = loadRun(root, a);
  const rb = loadRun(root, b);
  const summary = (r) => ({
    id: r.id,
    status: r.status,
    costUsd: r.totals?.costUsd ?? 0,
    durationMs: r.totals?.durationMs ?? 0,
    tasksDone: Object.values(r.tasks).filter((t) => t.status === 'done').length,
    tasks: r.plan.tasks.length,
    avgReview: avg(Object.values(r.tasks).map((t) => t.reviewScore).filter((x) => typeof x === 'number')),
    filesChanged: r.filesChanged?.length ?? 0,
    finalChecksPassed: r.finalChecks ? r.finalChecks.passed : null,
  });
  return { a: summary(ra), b: summary(rb) };
}

function avg(xs) {
  return xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null;
}

/** Runs that are not finished, for `sigil status`. */
export function activeRuns(root) {
  return listRuns(root).filter((r) => !TERMINAL_RUN.has(r.status));
}
