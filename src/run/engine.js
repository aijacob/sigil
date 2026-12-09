import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { loadConfig, resolveModel } from '../core/config.js';
import { loadPolicy, toolsForTier, bashRulesFor, tierFor } from '../security/policy.js';
import { loadProfile, scanRepo, profileCommands } from '../core/profile.js';
import { rolePrompt } from '../core/roster.js';
import * as git from '../core/git.js';
import { loadRun, saveRun, logEvent, TERMINAL_TASK } from '../core/state.js';
import { newId } from '../util/ids.js';
import { walkFiles } from '../util/fs.js';
import { SigilError } from '../util/errors.js';
import { audit, auditHead } from '../security/audit.js';
import { securityGate } from '../security/gate.js';
import { waves } from '../plan/graph.js';
import { estimatePlan, fitToBudget, tierForTask } from '../plan/estimate.js';
import { normalizeTasks, tasksFromText, planningPrompt, parseModelPlan, PLAN_SCHEMA } from '../plan/planner.js';
import { invokeWithFailover, getProvider } from './providers/index.js';
import { compileContext, taskPrompt, TASK_REPORT_SCHEMA } from './context.js';
import { LoopGuard } from './loopguard.js';
import { killSwitchOn, readControls, killReason } from './control.js';
import { runChecks, failureFeedback } from '../verify/checks.js';
import { reviewTask, reviewPasses } from '../verify/reviewer.js';
import { checkClaims } from '../verify/claims.js';
import { sealReceipt, writeReceipt, receiptDiff } from '../verify/receipts.js';
import { metricsFromChecks, recordSnapshot, lastSnapshot, compareSnapshots } from '../verify/snapshots.js';
import { recordSpend, spentOnRun, spentToday, spentTotal } from '../core/ledger.js';
import { recordOutcome, routeTier } from '../memory/learning.js';
import { addMemory } from '../memory/store.js';
import { logDecision } from '../memory/decisions.js';
import { proposeRule } from '../memory/rules.js';
import { extractJSON } from '../plan/planner.js';
import { notify } from '../notify/notify.js';
import { exportRun } from '../notify/otel.js';
import { BIN_PATH, VERSION } from '../version.js';
import { pluginChecks } from '../extend/plugins.js';

const VARIANT_HINTS = [
  'Make the smallest change that fully satisfies the task.',
  'Prefer clarity and robustness: handle edge cases explicitly and add thorough tests.',
  'Prefer the most idiomatic approach for this codebase, reusing existing helpers and patterns.',
  'Prefer performance and simplicity: avoid unnecessary abstraction and extra dependencies.',
];

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** The PreToolUse guard hook Claude Code runs for sigil agents (exec form, no shell). */
export function guardHook() {
  return { command: process.execPath, args: [BIN_PATH, 'hook', 'guard'] };
}

function context(root) {
  const cfg = loadConfig(root);
  const policy = loadPolicy(root);
  const profile = structuredClone(loadProfile(root) || scanRepo(root));
  // Installed plugins can contribute extra verification commands.
  for (const c of pluginChecks(root)) {
    const kind = ['test', 'lint', 'typecheck'].includes(c.kind) ? c.kind : 'lint';
    profile.commands[kind] = [...new Set([...(profile.commands[kind] || []), c.command])];
  }
  return { cfg, policy, profile };
}

/**
 * Plan a run from a brief, a recipe or explicit tasks. Nothing executes;
 * the run waits for approval (ask mode) or is pre-approved (auto mode).
 * @param {string} root
 * @param {{ brief: string, tasks?: object[], planner?: 'auto'|'model'|'text', budgetUsd?: number|null,
 *   tournament?: number, specFirst?: boolean, mode?: 'ask'|'auto', source?: string, baseRef?: string, meta?: object }} opts
 */
export async function planRun(root, opts) {
  const { cfg, policy, profile } = context(root);
  if (!git.hasCommits(root)) throw new SigilError('NO_COMMITS', 'This repository has no commits yet. Commit something first; sigil branches from a commit.');
  const files = walkFiles(root);
  let raw = opts.tasks;
  let questions = [];
  let plannerUsed = opts.tasks ? 'recipe' : 'text';
  let planCost = 0;
  if (!raw) {
    const fromText = tasksFromText(opts.brief);
    const wantModel = opts.planner === 'model' || (opts.planner !== 'text' && fromText.length === 1 && opts.brief.length > 140);
    if (wantModel) {
      const provider = getProvider(cfg, cfg.provider, root);
      if (!provider.available()) {
        if (opts.planner === 'model') throw new SigilError('PROVIDER_UNAVAILABLE', `The ${cfg.provider} CLI is not available, so a model cannot plan this run.`);
      } else {
        const res = await invokeWithFailover(cfg, root, {
          label: 'plan',
          prompt: planningPrompt(opts.brief, profile, files),
          systemAppend: rolePrompt(root, 'lead', profile, policy),
          cwd: root,
          model: resolveModel(cfg, 'large'),
          tier: 'read',
          tools: toolsForTier('read', policy),
          bashRules: [],
          jsonSchema: PLAN_SCHEMA,
          maxBudgetUsd: Math.min(1, cfg.budgets?.perTaskUsd ?? 1),
          timeoutMs: 10 * 60_000,
          hook: guardHook(),
          env: { SIGIL_ROOT: root, SIGIL_WORKDIR: root, SIGIL_TIER: 'read' },
        });
        planCost = res.costUsd || 0;
        try {
          const parsed = parseModelPlan(res);
          raw = parsed.tasks;
          questions = parsed.questions;
          plannerUsed = `model:${res.provider}`;
        } catch (err) {
          if (opts.planner === 'model') throw err;
        }
      }
    }
    if (!raw) {
      raw = fromText;
      plannerUsed = 'text';
    }
  }
  if (opts.specFirst) raw = raw.map((t) => ({ ...t, specFirst: t.type === 'docs' ? false : true }));
  if (opts.tournament && opts.tournament >= 2) raw = raw.map((t) => ({ ...t, tournament: Math.min(opts.tournament, 4) }));
  const { tasks, conflicts } = normalizeTasks(raw, { root, policy, files });
  let plan = { tasks, conflicts, planner: plannerUsed, questions };
  let budgetChanges = [];
  const budget = opts.budgetUsd ?? null;
  if (budget !== null) {
    const fitted = fitToBudget(root, plan, cfg, budget, waves(plan.tasks));
    plan = { ...fitted.plan, conflicts, planner: plannerUsed, questions };
    budgetChanges = fitted.changes;
    if (!fitted.fits) budgetChanges.push(`Even after these changes the estimate (${fitted.estimate.expected.toFixed(2)} USD) is over the budget. The run stops when the budget is used up.`);
  }
  const id = newId('run');
  const baseRef = opts.baseRef || 'HEAD';
  const baseSha = git.revParse(root, baseRef);
  const mode = opts.mode || cfg.mode;
  const run = {
    schema: 1,
    id,
    brief: String(opts.brief).slice(0, 20000),
    source: opts.source || 'cli',
    meta: opts.meta || {},
    createdAt: new Date().toISOString(),
    status: 'planned',
    mode,
    approved: mode === 'auto',
    approvedBy: mode === 'auto' ? 'auto mode' : null,
    provider: cfg.provider,
    base: { branch: opts.baseRef && opts.baseRef !== 'HEAD' && git.branchExists(root, opts.baseRef) ? opts.baseRef : git.currentBranch(root), sha: baseSha },
    resultBranch: `sigil/${id}/result`,
    budget: { perRunUsd: budget ?? cfg.budgets.perRunUsd, perTaskUsd: cfg.budgets.perTaskUsd, autopilotChanges: budgetChanges },
    plan,
    estimate: estimatePlan(root, plan, cfg, waves(plan.tasks)),
    tasks: Object.fromEntries(plan.tasks.map((t) => [t.id, { status: 'pending', attempts: 0, guidance: [], checkpoints: [] }])),
    totals: { costUsd: planCost, unknownCost: 0, durationMs: 0 },
  };
  saveRun(root, run);
  if (planCost) recordSpend(root, { runId: id, purpose: 'plan', provider: cfg.provider, costUsd: planCost });
  logEvent(root, id, 'run.planned', { tasks: plan.tasks.length, planner: plannerUsed, estimateUsd: run.estimate.expected });
  audit(root, 'user', 'run.plan', { runId: id, brief: run.brief.slice(0, 300), tasks: plan.tasks.length, mode });
  return run;
}

/** Approve a planned run, or individual risky tasks in it. */
export function approve(root, runId, { taskIds = null, by = 'user' } = {}) {
  const run = loadRun(root, runId);
  if (taskIds?.length) {
    for (const id of taskIds) {
      if (!run.tasks[id]) throw new SigilError('NOT_FOUND', `No task ${id} in ${runId}`);
      run.tasks[id].approvedBy = by;
      if (run.tasks[id].status === 'needs_approval') run.tasks[id].status = 'pending';
    }
  } else {
    run.approved = true;
    run.approvedBy = by;
    for (const t of Object.values(run.tasks)) {
      if (t.status === 'needs_approval') {
        t.status = 'pending';
        t.approvedBy = by;
      }
    }
    for (const t of run.plan.tasks) if (t.needsApproval?.length) run.tasks[t.id].approvedBy ||= by;
  }
  saveRun(root, run);
  logEvent(root, runId, 'run.approved', { taskIds, by });
  audit(root, by, 'run.approve', { runId, taskIds });
  return run;
}

function budgetRemaining(root, run, cfg) {
  const limits = [];
  if (run.budget.perRunUsd != null) limits.push(run.budget.perRunUsd - spentOnRun(root, run.id));
  if (cfg.budgets.perDayUsd != null) limits.push(cfg.budgets.perDayUsd - spentToday(root));
  if (cfg.budgets.perProjectUsd != null) limits.push(cfg.budgets.perProjectUsd - spentTotal(root));
  return limits.length ? Math.min(...limits) : Infinity;
}

/**
 * Execute an approved run. Tasks run in parallel worktrees in dependency
 * order, each verified, reviewed, claim-checked and gated before being
 * merged into the run's result branch. The person's own branch is never
 * changed; `sigil merge` does that on request.
 * @param {string} root
 * @param {string} runId
 * @param {{ onEvent?: (ev: object) => void, signal?: AbortSignal }} [opts]
 */
export async function executeRun(root, runId, opts = {}) {
  const { cfg, policy, profile } = context(root);
  let run = loadRun(root, runId);
  if (!run.approved) throw new SigilError('NEEDS_APPROVAL', `Run ${runId} is waiting for approval. Review it with \`sigil ghost ${runId}\`, then \`sigil approve ${runId}\`.`);
  if (killSwitchOn(root)) throw new SigilError('KILL_SWITCH', `The kill switch is on${killReason(root) ? ` (${killReason(root)})` : ''}. Turn it off with \`sigil kill --off\`.`);
  if (['done', 'cancelled'].includes(run.status)) throw new SigilError('RUN_FINISHED', `Run ${runId} is already ${run.status}.`);
  if (run.pid && run.pid !== process.pid && run.heartbeat && Date.now() - Date.parse(run.heartbeat) < 20_000 && processAlive(run.pid)) {
    throw new SigilError('ALREADY_RUNNING', `Run ${runId} is already being executed by process ${run.pid}.`);
  }
  const emit = (type, data = {}) => {
    const ev = logEvent(root, runId, type, data);
    opts.onEvent?.(ev);
    return ev;
  };
  const base = git.worktreeBase(root);
  const integrationDir = join(base, runId, '_result');
  if (!existsSync(integrationDir)) git.addWorktree(root, integrationDir, run.resultBranch, run.base.sha);
  git.linkDependencies(root, integrationDir);

  // Recover tasks a crashed process left as running.
  for (const [id, st] of Object.entries(run.tasks)) {
    if (st.status === 'running') {
      st.status = 'pending';
      st.note = 'restarted after an interruption';
      for (const wt of st.worktrees || []) git.removeWorktree(root, wt);
      st.worktrees = [];
      emit('task.recovered', { taskId: id });
    }
  }
  run.status = 'running';
  run.startedAt ||= new Date().toISOString();
  run.pid = process.pid;
  run.heartbeat = new Date().toISOString();
  saveRun(root, run);
  emit('run.started', { pid: process.pid });
  audit(root, 'sigil', 'run.start', { runId });

  const active = new Map();
  let controlCursor = readControls(root, runId).cursor;
  let stopping = null;
  let pausing = false;
  const started = Date.now();
  const save = () => {
    run.heartbeat = new Date().toISOString();
    saveRun(root, run);
  };
  // Keep the heartbeat fresh during long agent turns, so the console and
  // CLI can tell a live engine from a crashed one and never start a second.
  const heartbeat = setInterval(() => {
    try {
      save();
    } catch {
      /* a missed heartbeat is harmless */
    }
  }, 5000);
  heartbeat.unref?.();

  const handleControls = () => {
    const { commands, cursor } = readControls(root, runId, controlCursor);
    controlCursor = cursor;
    for (const c of commands) {
      if (c.action === 'stop') stopping = 'stopped by request';
      else if (c.action === 'pause') pausing = true;
      else if (c.action === 'approve') {
        for (const id of c.taskIds || Object.keys(run.tasks)) {
          const st = run.tasks[id];
          if (!st) continue;
          st.approvedBy = c.by || 'user';
          if (st.status === 'needs_approval') st.status = 'pending';
        }
        emit('task.approved', { taskIds: c.taskIds, by: c.by });
      } else if (c.action === 'reject') {
        for (const id of c.taskIds || []) {
          const st = run.tasks[id];
          if (st && st.status === 'needs_approval') {
            st.status = 'skipped';
            st.note = 'rejected by a person';
          }
        }
      } else if (c.action === 'steer' && c.taskId && run.tasks[c.taskId]) {
        const st = run.tasks[c.taskId];
        st.guidance = [...(st.guidance || []), String(c.guidance || '').slice(0, 2000)];
        if (active.has(c.taskId)) active.get(c.taskId).controller.abort('steer');
        else if (['stuck', 'failed', 'needs_input'].includes(st.status)) {
          st.status = 'pending';
          st.note = 'restarted with guidance';
        }
        emit('task.steered', { taskId: c.taskId });
      } else if (c.action === 'skip' && c.taskId && run.tasks[c.taskId]) {
        if (active.has(c.taskId)) active.get(c.taskId).controller.abort('skip');
        run.tasks[c.taskId].status = 'skipped';
        run.tasks[c.taskId].note = 'skipped by a person';
      }
    }
    if (killSwitchOn(root)) stopping = 'kill switch';
    if (opts.signal?.aborted) stopping = 'interrupted';
    if (stopping) for (const a of active.values()) a.controller.abort(stopping);
    save();
  };

  const depsDone = (task) => task.deps.every((d) => run.tasks[d]?.status === 'done');
  const depsFailed = (task) => task.deps.some((d) => ['failed', 'skipped', 'stuck', 'conflict', 'cancelled'].includes(run.tasks[d]?.status));

  for (;;) {
    handleControls();
    if (stopping) break;
    for (const t of run.plan.tasks) {
      const st = run.tasks[t.id];
      if (st.status === 'pending' && depsFailed(t)) {
        st.status = 'skipped';
        st.note = 'a task it depends on did not finish';
        emit('task.skipped', { taskId: t.id, reason: st.note });
      }
    }
    let budgetBlocked = false;
    if (!pausing) {
      for (const t of run.plan.tasks) {
        if (active.size >= cfg.concurrency) break;
        const st = run.tasks[t.id];
        if (st.status !== 'pending' || !depsDone(t)) continue;
        if (t.needsApproval?.length && !st.approvedBy) {
          st.status = 'needs_approval';
          emit('task.needs_approval', { taskId: t.id, categories: t.needsApproval });
          notify(cfg, { title: `sigil: approval needed (${run.id})`, message: `${t.id} ${t.title} touches ${t.needsApproval.join(', ')}. Approve with: sigil approve ${run.id} --task ${t.id}`, priority: 'high' }).catch(() => {});
          continue;
        }
        const remaining = budgetRemaining(root, run, cfg);
        const need = Math.max(0.05, (run.estimate?.perTask?.[t.id]?.low ?? 0.05));
        if (remaining < need) {
          budgetBlocked = true;
          continue;
        }
        const controller = new AbortController();
        const promise = runTask({ root, cfg, policy, profile, run, task: t, controller, emit, integrationDir, perTaskCap: Math.min(run.budget.perTaskUsd ?? Infinity, remaining) })
          .catch((err) => {
            run.tasks[t.id].status = 'failed';
            run.tasks[t.id].note = `internal error: ${err.message}`;
            emit('task.error', { taskId: t.id, error: err.message });
          })
          .finally(() => {
            active.delete(t.id);
            save();
          });
        active.set(t.id, { controller, promise });
        run.tasks[t.id].status = 'running';
        save();
      }
    }
    if (!active.size) {
      const awaitingPeople = Object.values(run.tasks).some((s) => s.status === 'needs_approval');
      if (opts.waitForApprovals && awaitingPeople && !budgetBlocked) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      if (budgetBlocked) {
        run.budgetExhausted = true;
        emit('run.budget_exhausted', { remaining: budgetRemaining(root, run, cfg) });
      }
      break;
    }
    await Promise.race([...[...active.values()].map((a) => a.promise), new Promise((r) => setTimeout(r, 700))]);
  }
  await Promise.allSettled([...active.values()].map((a) => a.promise));
  clearInterval(heartbeat);

  // Finish: verify the combined result, write the run receipt, notify.
  const states = Object.values(run.tasks);
  const doneCount = states.filter((s) => s.status === 'done').length;
  const waiting = states.some((s) => ['pending', 'needs_approval'].includes(s.status));
  if (stopping) run.status = 'stopped';
  else if (pausing && waiting) run.status = 'paused';
  else if (waiting && !run.budgetExhausted) run.status = 'waiting';
  else if (doneCount === states.length) run.status = 'done';
  else if (doneCount > 0) run.status = 'partial';
  else run.status = 'failed';
  for (const s of states) if (s.status === 'pending' && run.status === 'stopped') s.note = 'not started (run stopped)';

  let finalChecks = null;
  let regressions = [];
  if (doneCount > 0 && !stopping) {
    emit('run.final_checks', {});
    finalChecks = await runChecks(integrationDir, profile, cfg, {});
    const reviewScores = states.map((s) => s.reviewScore).filter((x) => typeof x === 'number');
    const snap = { runId, metrics: metricsFromChecks(finalChecks), avgReviewScore: reviewScores.length ? reviewScores.reduce((a, b) => a + b, 0) / reviewScores.length : null, costUsd: spentOnRun(root, runId) };
    regressions = compareSnapshots(lastSnapshot(root, runId), snap);
    recordSnapshot(root, snap);
    if (finalChecks.ran && !finalChecks.passed && run.status === 'done') run.status = 'partial';
  }
  run.totals.costUsd = spentOnRun(root, runId);
  run.totals.durationMs = (run.totals.durationMs || 0) + (Date.now() - started);
  run.finishedAt = new Date().toISOString();
  run.finalChecks = finalChecks;
  run.regressions = regressions;
  const resultHead = git.headSha(integrationDir);
  run.resultSha = resultHead;
  run.filesChanged = resultHead !== run.base.sha ? git.changedFiles(integrationDir, run.base.sha, resultHead) : [];
  delete run.pid;
  save();

  if (!['paused', 'waiting'].includes(run.status)) {
    const receipt = sealReceipt({
      kind: 'run',
      runId,
      brief: run.brief,
      status: run.status,
      base: run.base,
      resultBranch: run.resultBranch,
      resultSha: resultHead,
      budget: run.budget,
      totals: run.totals,
      tasks: run.plan.tasks.map((t) => ({ id: t.id, title: t.title, status: run.tasks[t.id].status, costUsd: run.tasks[t.id].costUsd ?? null, reviewScore: run.tasks[t.id].reviewScore ?? null, note: run.tasks[t.id].note || null })),
      finalChecks,
      regressions,
      filesChanged: run.filesChanged,
      auditHead: auditHead(root),
      createdAt: new Date().toISOString(),
    });
    run.receipt = writeReceipt(root, runId, 'run', receipt);
    // Task worktrees are disposable; their branches keep the work.
    for (const st of states) for (const wt of st.worktrees || []) git.removeWorktree(root, wt);
    git.removeWorktree(root, integrationDir);
    save();
  }
  emit('run.finished', { status: run.status, costUsd: run.totals.costUsd });
  audit(root, 'sigil', 'run.finish', { runId, status: run.status, costUsd: run.totals.costUsd });
  const doneList = run.plan.tasks.filter((t) => run.tasks[t.id].status === 'done').length;
  notify(cfg, { title: `sigil run ${run.status}: ${run.id}`, message: `${doneList}/${run.plan.tasks.length} tasks done · $${run.totals.costUsd.toFixed(2)}${regressions.length ? ` · ${regressions.length} regression(s)` : ''}` }).catch(() => {});
  exportRun(cfg, run, VERSION).catch(() => {});
  return run;
}

async function invokeAgent({ root, cfg, policy, profile, run, task, workdir, variantHint, retryFeedback, controller, emit, perTaskCap, guidance, depSummaries, modelOverride }) {
  const st = run.tasks[task.id];
  const role = task.role || 'builder';
  const tier = tierFor(policy, role);
  const routed = !task.tier ? routeTier(root, task.type) : { tier: null };
  const tierName = task.tier || routed.tier || tierForTask(task);
  const model = modelOverride || resolveModel(cfg, tierName);
  const ctx = compileContext({ root, workdir, task, cfg, policy, depSummaries, guidance });
  const prompt = taskPrompt(task, ctx, { specFirst: task.specFirst, variantHint, retryFeedback });
  const systemAppend = rolePrompt(root, role, profile, policy);
  const bashCommands = [...new Set([...policy.allow.commands, ...profileCommands(profile)])];
  const guard = new LoopGuard({ ...cfg.loopGuard, maxTurns: (cfg.maxTurnsPerTask ?? 40) * 2, readOnlyTask: tier === 'read' });
  let lastSnapshotAt = 0;
  let lastText = '';
  const res = await invokeWithFailover(
    cfg,
    root,
    {
      label: `${task.id} ${task.title}`,
      prompt,
      systemAppend,
      cwd: workdir,
      model,
      tier,
      tools: toolsForTier(tier, policy),
      bashRules: tier === 'run' || tier === 'network' ? bashRulesFor(bashCommands) : [],
      jsonSchema: TASK_REPORT_SCHEMA,
      maxBudgetUsd: perTaskCap === Infinity ? undefined : perTaskCap,
      timeoutMs: (cfg.taskTimeoutMinutes ?? 30) * 60_000,
      signal: controller.signal,
      hook: guardHook(),
      env: { SIGIL_ROOT: root, SIGIL_RUN: run.id, SIGIL_TASK: task.id, SIGIL_WORKDIR: workdir, SIGIL_TIER: tier },
      onEvent: (ev) => {
        if (ev.kind === 'text') lastText = ev.text;
        const trip = guard.feed(ev);
        if (trip) {
          emit('task.loop_detected', { taskId: task.id, reason: trip });
          controller.abort(`loop: ${trip}`);
        }
        if (ev.kind === 'tool' && ['Edit', 'Write'].includes(ev.name) && Date.now() - lastSnapshotAt > 15_000) {
          lastSnapshotAt = Date.now();
          try {
            const sha = git.snapshot(workdir, `refs/sigil/checkpoints/${run.id}/${task.id}`, `checkpoint ${task.id}`);
            if (sha) {
              st.checkpoints.push({ sha, label: 'during work', ts: new Date().toISOString() });
              emit('checkpoint', { taskId: task.id, sha, label: 'during work' });
            }
          } catch {
            /* checkpoints are best effort while the agent works */
          }
        }
        if (ev.kind === 'tool') {
          let target = ev.input?.file_path || ev.input?.command || ev.input?.pattern || null;
          if (typeof target === 'string' && target.startsWith(workdir)) target = target.slice(workdir.length).replace(/^[\\/]+/, '');
          emit('agent.tool', { taskId: task.id, tool: ev.name, target: typeof target === 'string' ? target.slice(0, 200) : null });
        }
      },
    },
    (name, err) => emit('provider.failover', { taskId: task.id, from: name, error: err }),
  );
  const overheadTokens = ctx.tokens + Math.ceil(systemAppend.length / 4);
  recordSpend(root, { runId: run.id, taskId: task.id, purpose: retryFeedback ? 'retry' : 'task', provider: res.provider, model, type: task.type, costUsd: res.costUsd ?? undefined, tokens: res.usage, overheadTokens });
  return { res, model, tier, tierName, overheadTokens, contextBreakdown: ctx.breakdown, routed, lastText };
}

/** Execute one task (or a tournament of variants) and merge the winner. */
async function runTask({ root, cfg, policy, profile, run, task, controller, emit, integrationDir, perTaskCap }) {
  const st = run.tasks[task.id];
  st.startedAt = new Date().toISOString();
  st.attempts = (st.attempts || 0) + 1;
  st.worktrees = [];
  emit('task.started', { taskId: task.id, title: task.title });
  const startSha = git.headSha(integrationDir);
  const depSummaries = task.deps.map((d) => ({ id: d, title: run.plan.tasks.find((x) => x.id === d)?.title, summary: run.tasks[d]?.summary || '' }));
  const variants = task.tournament >= 2 ? task.tournament : 1;
  const results = [];
  const variantControllers = [];
  for (let v = 0; v < variants; v++) {
    const suffix = variants > 1 ? `-v${v + 1}` : '';
    const workdir = join(git.worktreeBase(root), run.id, `${task.id}${suffix}`);
    const branch = `sigil/${run.id}/${task.id}${suffix}`;
    if (existsSync(workdir)) git.removeWorktree(root, workdir);
    if (git.branchExists(root, branch)) git.deleteBranch(root, branch);
    git.addWorktree(root, workdir, branch, startSha);
    git.linkDependencies(root, workdir);
    st.worktrees.push(workdir);
    const vc = new AbortController();
    controller.signal.addEventListener('abort', () => vc.abort(controller.signal.reason), { once: true });
    variantControllers.push(vc);
    results.push(
      attemptVariant({ root, cfg, policy, profile, run, task, workdir, branch, startSha, variant: v, variants, controller: vc, emit, perTaskCap: perTaskCap / variants, depSummaries }),
    );
  }
  const outcomes = await Promise.all(results);
  const reason = controller.signal.reason;
  if (controller.signal.aborted && reason === 'steer') {
    st.status = 'pending';
    st.note = 'restarting with new guidance';
    emit('task.restart', { taskId: task.id });
    return;
  }
  if (controller.signal.aborted && (reason === 'skip' || /kill|stop|interrupt/.test(String(reason)))) {
    st.status = reason === 'skip' ? 'skipped' : 'cancelled';
    st.note = String(reason);
    st.finishedAt = new Date().toISOString();
    return;
  }

  let winner = null;
  if (variants > 1) {
    for (const o of outcomes) o.score = o.passed ? 100 + (o.reviewScore ?? 0) * 5 - (o.costUsd ?? 0) * 10 - o.linesChanged / 200 : -1;
    const ranked = [...outcomes].sort((a, b) => b.score - a.score);
    winner = ranked[0].passed ? ranked[0] : null;
    st.tournament = outcomes.map((o) => ({ variant: o.variant, branch: o.branch, passed: o.passed, score: Math.round(o.score * 10) / 10, reviewScore: o.reviewScore, costUsd: o.costUsd, linesChanged: o.linesChanged, hint: o.hint, receipt: o.receiptName, failure: o.failure || null }));
    emit('tournament.result', { taskId: task.id, winner: winner?.variant ?? null, scores: st.tournament.map((x) => x.score) });
  } else {
    winner = outcomes[0].passed ? outcomes[0] : null;
  }
  const chosen = winner || outcomes[0];
  st.costUsd = outcomes.reduce((s, o) => s + (o.costUsd || 0), 0);
  st.tokens = outcomes.reduce((acc, o) => ({ input: acc.input + (o.tokens?.input || 0), output: acc.output + (o.tokens?.output || 0) }), { input: 0, output: 0 });
  st.overheadTokens = outcomes.reduce((s, o) => s + (o.overheadTokens || 0), 0);
  st.provider = chosen.provider;
  st.model = chosen.model;
  st.reviewScore = chosen.reviewScore ?? null;
  st.checksPassed = chosen.checksPassed;
  st.filesChanged = chosen.files;
  st.summary = chosen.summary;
  st.receipt = chosen.receiptName;
  st.branch = chosen.branch;
  st.commit = chosen.commit;
  if (chosen.status === 'stuck') {
    st.status = 'stuck';
    st.question = chosen.question;
    st.note = chosen.failure;
    st.finishedAt = new Date().toISOString();
    notify(cfg, { title: `sigil: ${task.id} needs you`, message: `${task.title}: ${chosen.question}\nAnswer with: sigil steer ${run.id} ${task.id} "your guidance"`, priority: 'high' }).catch(() => {});
    return;
  }
  if (!winner) {
    st.status = 'failed';
    st.note = chosen.failure || 'did not pass verification';
    st.finishedAt = new Date().toISOString();
    emit('task.failed', { taskId: task.id, reason: st.note });
    return;
  }
  // Merge the winning branch into the run's result branch.
  const merged = await mergeIntoResult({ root, cfg, policy, profile, run, task, integrationDir, branch: winner.branch, emit, controller });
  if (!merged.ok) {
    st.status = 'conflict';
    st.note = `could not merge cleanly: ${merged.conflicts.join(', ')}`;
    st.finishedAt = new Date().toISOString();
    emit('task.conflict', { taskId: task.id, files: merged.conflicts });
    return;
  }
  st.status = 'done';
  st.mergeSha = merged.sha;
  st.checkpoints.push({ sha: merged.sha, label: 'merged into result', ts: new Date().toISOString() });
  st.finishedAt = new Date().toISOString();
  emit('checkpoint', { taskId: task.id, sha: merged.sha, label: 'merged into result' });
  emit('task.done', { taskId: task.id, costUsd: st.costUsd, reviewScore: st.reviewScore });
}

async function attemptVariant({ root, cfg, policy, profile, run, task, workdir, branch, startSha, variant, variants, controller, emit, perTaskCap, depSummaries }) {
  const st = run.tasks[task.id];
  const hint = variants > 1 ? VARIANT_HINTS[variant % VARIANT_HINTS.length] : null;
  const receiptName = variants > 1 ? `${task.id}-v${variant + 1}` : task.id;
  const maxRetries = cfg.verify?.retries ?? 1;
  let retryFeedback = null;
  let costUsd = 0;
  let tokens = { input: 0, output: 0 };
  let overheadTokens = 0;
  let last = null;
  let report = null;
  let checks = null;
  let gate = null;
  let files = [];
  let diffText = '';
  let commit = null;
  let review = null;
  let reviewError = null;
  let claims = null;
  const started = Date.now();
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const out = await invokeAgent({ root, cfg, policy, profile, run, task, workdir, variantHint: hint, retryFeedback, controller, emit, perTaskCap: Math.max(0.01, perTaskCap - costUsd), guidance: st.guidance || [], depSummaries });
    last = out;
    if (out.res.costUsd != null) costUsd += out.res.costUsd;
    tokens = { input: tokens.input + (out.res.usage?.input || 0) + (out.res.usage?.cacheRead || 0) + (out.res.usage?.cacheWrite || 0), output: tokens.output + (out.res.usage?.output || 0) };
    overheadTokens += out.overheadTokens;
    const reason = String(controller.signal.reason || '');
    if (controller.signal.aborted && reason.startsWith('loop:')) {
      commit = git.commitAll(workdir, `sigil(${task.id}): work in progress before stopping`);
      const question = `The agent ${reason.slice(6)}. What should it do differently? Last thing it said: "${(out.lastText || '').slice(0, 300)}"`;
      return finishVariant({ status: 'stuck', question, failure: `stopped: ${reason.slice(6)}` });
    }
    if (controller.signal.aborted) return finishVariant({ status: 'cancelled', failure: reason });
    report = out.res.structured || extractJSON(out.res.text) || { status: out.res.ok ? 'done' : 'blocked', summary: (out.res.text || out.res.error || '').slice(0, 2000), claims: [], commandsRun: [] };
    if (!out.res.ok && !report.summary) report.summary = out.res.error || 'the agent stopped with an error';
    if (report.status === 'needs_input' || report.status === 'blocked') {
      commit = git.commitAll(workdir, `sigil(${task.id}): partial work`);
      return finishVariant({ status: 'stuck', question: report.question || report.summary || 'The agent is blocked and did not say why.', failure: 'the agent asked for input' });
    }
    if (!out.res.ok && out.res.budgetExceeded) {
      commit = git.commitAll(workdir, `sigil(${task.id}): partial work (budget reached)`);
      return finishVariant({ status: 'failed', failure: 'reached its budget before finishing' });
    }
    if (!out.res.ok) return finishVariant({ status: 'failed', failure: out.res.error || 'the agent failed' });
    commit = git.commitAll(workdir, `sigil(${task.id}): ${task.title}`) || commit;
    if (commit) {
      st.checkpoints.push({ sha: commit, label: attempt ? `after retry ${attempt}` : 'agent finished', ts: new Date().toISOString(), variant });
      emit('checkpoint', { taskId: task.id, sha: commit, label: attempt ? `after retry ${attempt}` : 'agent finished', variant });
    }
    files = git.changedFiles(workdir, startSha);
    diffText = files.length ? git.diff(workdir, startSha) : '';
    gate = await securityGate({ diffText, changedFiles: files, policy, workdir, offline: cfg.offline });
    if (!gate.passed) return finishVariant({ status: 'failed', failure: `security gate: ${gate.blocking.map((b) => b.message).join('; ')}` });
    if (!files.length) {
      if (task.type === 'docs' || /\b(investigate|analy[sz]e|review|audit|report)\b/i.test(task.title)) break;
      return finishVariant({ status: 'failed', failure: 'the agent made no changes' });
    }
    emit('task.verifying', { taskId: task.id, variant });
    checks = await runChecks(workdir, profile, cfg, {});
    if (checks.passed || !cfg.verify?.blockOnRed) break;
    if (attempt < maxRetries) {
      retryFeedback = failureFeedback(checks);
      emit('task.retry', { taskId: task.id, variant, attempt: attempt + 1 });
    }
  }
  if (checks && !checks.passed && cfg.verify?.blockOnRed !== false) {
    return finishVariant({ status: 'failed', failure: `checks failed: ${checks.results.filter((r) => !r.passed).map((r) => r.command).join(', ')}` });
  }
  if (cfg.verify?.reviewer !== false && files.length) {
    emit('task.reviewing', { taskId: task.id, variant });
    const rv = await reviewTask({ root, cfg, policy, profile, workdir, task, diffText, checks, signal: controller.signal, env: { SIGIL_ROOT: root, SIGIL_RUN: run.id, SIGIL_TASK: task.id, SIGIL_WORKDIR: workdir, SIGIL_TIER: 'read' }, hook: guardHook() });
    review = rv.review;
    reviewError = rv.error;
    if (rv.cost != null) costUsd += rv.cost;
    recordSpend(root, { runId: run.id, taskId: task.id, purpose: 'review', provider: rv.provider, model: rv.model, type: task.type, costUsd: rv.cost ?? undefined, tokens: rv.usage });
    if (review?.verdict === 'request_changes') for (const s of review.ruleSuggestions || []) proposeRule(root, s, { runId: run.id, taskId: task.id });
  }
  claims = cfg.verify?.claimCheck !== false ? checkClaims({ report, changedFiles: files, checks, diffText }) : null;
  let failure = null;
  if (cfg.verify?.reviewer !== false && files.length) {
    if (!review && cfg.verify?.requireReview !== false) failure = `no independent review: ${reviewError}`;
    else if (review && !reviewPasses(review, cfg.verify?.minReviewScore ?? 7)) failure = `review requested changes (score ${review.score}/10)`;
  }
  if (!failure && claims && !claims.ok) failure = `claims contradicted by evidence: ${claims.contradicted.map((c) => c.claim).slice(0, 3).join('; ')}`;
  for (const l of report?.lessons || []) {
    try {
      addMemory(root, { text: l, source: 'agent', kind: 'lesson', provenance: { runId: run.id, taskId: task.id } }, cfg);
    } catch {
      /* lessons are optional */
    }
  }
  for (const d of report?.decisions || []) logDecision(root, { decision: d.decision, why: d.why, by: `agent:${task.role}`, runId: run.id, taskId: task.id });
  return finishVariant({ status: failure ? 'failed' : 'done', failure, passed: !failure });

  function finishVariant({ status, failure: why = null, question = null, passed = false }) {
    const numstat = commit ? git.numstat(workdir, startSha) : [];
    if (!diffText && commit) {
      files = git.changedFiles(workdir, startSha);
      diffText = files.length ? git.diff(workdir, startSha) : '';
    }
    const receipt = sealReceipt({
      kind: 'task',
      runId: run.id,
      task: { id: task.id, title: task.title, type: task.type, description: task.description, acceptance: task.acceptance },
      variant: variants > 1 ? { index: variant + 1, of: variants, hint } : null,
      status,
      failure: why,
      question,
      provider: last?.res?.provider || cfg.provider,
      model: last?.model || null,
      routing: last?.routed?.tier ? last.routed.reason : null,
      branch,
      commit: commit || startSha,
      base: startSha,
      durationMs: Date.now() - started,
      cost: { usd: costUsd, known: last?.res?.costUsd != null, tokens, overheadTokens, contextBreakdown: last?.contextBreakdown || null },
      report,
      files: numstat,
      checks,
      review,
      reviewError,
      claims,
      gate,
      risks: task.risks,
      approvedBy: st.approvedBy || null,
      checkpoints: st.checkpoints.filter((c) => c.variant === undefined || c.variant === variant),
      diff: receiptDiff(diffText),
      auditHead: auditHead(root),
      createdAt: new Date().toISOString(),
    });
    writeReceipt(root, run.id, receiptName, receipt);
    recordOutcome(root, { runId: run.id, taskId: task.id, type: task.type, role: task.role, model: last?.model, tier: last?.tierName, provider: last?.res?.provider, success: status === 'done', reviewScore: review?.score, costUsd: last?.res?.costUsd != null ? costUsd : null, durationMs: Date.now() - started });
    emit('task.receipt', { taskId: task.id, variant, status, receipt: receiptName });
    const linesChanged = numstat.reduce((s, f) => s + f.additions + f.deletions, 0);
    return { status, passed: passed && status === 'done', failure: why, question, variant: variant + 1, hint, branch, commit, files, costUsd, tokens, overheadTokens, reviewScore: review?.score ?? null, checksPassed: checks ? checks.passed : null, summary: report?.summary || '', receiptName, provider: last?.res?.provider, model: last?.model, linesChanged };
  }
}

/**
 * Merge a task branch into the result branch. On conflicts, a builder
 * agent resolves them inside the result worktree, then sigil checks no
 * conflict markers remain and the checks still pass; otherwise the merge
 * is aborted and the task is marked as a conflict for a person to handle.
 */
async function mergeIntoResult({ root, cfg, policy, profile, run, task, integrationDir, branch, emit, controller }) {
  const msg = `sigil: merge ${task.id} ${task.title}`;
  const m = git.mergeBranch(integrationDir, branch, msg);
  if (m.ok) return { ok: true, sha: git.headSha(integrationDir), conflicts: [] };
  emit('merge.conflict', { taskId: task.id, files: m.conflicts });
  if (cfg.mergeResolution === false) {
    git.abortMerge(integrationDir);
    return { ok: false, conflicts: m.conflicts };
  }
  const prompt = `Two pieces of work changed the same lines. Resolve the git merge conflicts in these files so both changes are kept correctly:
${m.conflicts.map((f) => `- ${f}`).join('\n')}

Edit each file to remove every conflict marker (<<<<<<<, =======, >>>>>>>) and keep the intent of both sides. Do not change anything else.
Then reply with a JSON report as usual.`;
  const tier = 'write';
  const res = await invokeWithFailover(cfg, root, {
    label: `resolve ${task.id}`,
    prompt,
    systemAppend: rolePrompt(root, 'builder', profile, policy),
    cwd: integrationDir,
    model: resolveModel(cfg, 'medium'),
    tier,
    tools: toolsForTier(tier, policy),
    bashRules: [],
    jsonSchema: TASK_REPORT_SCHEMA,
    maxBudgetUsd: Math.min(1, cfg.budgets?.perTaskUsd ?? 1),
    timeoutMs: 10 * 60_000,
    signal: controller.signal,
    hook: guardHook(),
    env: { SIGIL_ROOT: root, SIGIL_RUN: run.id, SIGIL_TASK: task.id, SIGIL_WORKDIR: integrationDir, SIGIL_TIER: tier },
  });
  recordSpend(root, { runId: run.id, taskId: task.id, purpose: 'merge', provider: res.provider, model: resolveModel(cfg, 'medium'), costUsd: res.costUsd ?? undefined, tokens: res.usage });
  const stillConflicted = m.conflicts.filter((f) => {
    try {
      return /^(<{7}|={7}|>{7})( |$)/m.test(readFileSync(join(integrationDir, f), 'utf8'));
    } catch {
      return false;
    }
  });
  if (!res.ok || stillConflicted.length) {
    git.abortMerge(integrationDir);
    return { ok: false, conflicts: stillConflicted.length ? stillConflicted : m.conflicts };
  }
  const sha = git.concludeMerge(integrationDir, `${msg} (conflicts resolved by agent)`);
  const checks = await runChecks(integrationDir, profile, cfg, {});
  if (checks.ran && !checks.passed && cfg.verify?.blockOnRed !== false) {
    git.resetHard(integrationDir, `${sha}~1`);
    return { ok: false, conflicts: m.conflicts };
  }
  emit('merge.resolved', { taskId: task.id, sha });
  return { ok: true, sha, conflicts: [] };
}

export { TERMINAL_TASK };
