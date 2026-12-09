import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { join, resolve, basename } from 'node:path';
import { existsSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { c, sym, stripAnsi } from './util/color.js';
import { usd, fmtDuration, fmtTokens } from './util/tokens.js';
import { SigilError } from './util/errors.js';
import { assertId } from './util/ids.js';
import { ensureDir } from './util/fs.js';
import { VERSION } from './version.js';
import { repoRoot } from './core/git.js';
import { loadConfig, sigilDir } from './core/config.js';
import { planInstall, applyInstall, uninstall } from './core/install.js';
import { scanRepo, saveProfile } from './core/profile.js';
import { doctor } from './core/doctor.js';
import { loadRun, listRuns, latestRunId, readEvents, updateRun, briefTitle } from './core/state.js';
import { planRun, executeRun, approve } from './run/engine.js';
import { sendControl, setKillSwitch } from './run/control.js';
import { mergeRun, rollbackRun, cleanRun, prRun, explainRun, forkRun, compareRuns } from './run/operations.js';
import { ghostRun } from './plan/ghost.js';
import { renderRun, renderGhost, colorStatus } from './ui/tui.js';
import { statusLine } from './ui/statusline.js';
import { startConsole, engineAlive } from './ui/console.js';
import { receiptPaths, verifyReceiptIntegrity } from './verify/receipts.js';
import { allMemory, addMemory, searchMemory, updateMemory, deleteMemory, pruneMemory } from './memory/store.js';
import { listDecisions, searchDecisions, logDecision } from './memory/decisions.js';
import { listProposed, approveRule, rejectRule, addApprovedRule, approvedRules } from './memory/rules.js';
import { stats } from './memory/learning.js';
import { spendReport } from './core/ledger.js';
import { verifyAudit, exportAudit, audit } from './security/audit.js';
import { writeMap } from './extend/map.js';
import { listRecipes, getRecipe, renderRecipe } from './extend/recipes.js';
import { addSchedule, listSchedules, removeSchedule, runDue, writeWorkflow, localSchedulerHelp } from './extend/schedule.js';
import { runEvals } from './extend/evals.js';
import { runBench } from './extend/bench.js';
import { generateSbom } from './security/sbom.js';
import { generateKeys, signTree, verifyTree } from './security/signing.js';
import { scaffoldPlugin, validatePlugin, installPlugin, listPlugins, removePlugin } from './extend/plugins.js';
import { planFromTicket, planFromReview } from './integrations/ticket.js';
import { labelledIssues } from './integrations/github.js';
import { startMcpServer } from './mcp/server.js';
import { runGuardHook } from './hooks/guard.js';
import { createDemo } from './demo.js';

const out = (s = '') => process.stdout.write(s + '\n');
const err = (s = '') => process.stderr.write(s + '\n');

const HELP = `${c.bold('sigil')} ${VERSION}: agent teams for Claude Code that prove their work.

${c.bold('Start')}
  sigil init                      Set up sigil in this repo (previews every change first)
  sigil demo                      Try everything on a throwaway repo, no AI calls, no cost
  sigil doctor                    Check setup, show active features and token overhead
  sigil scan · sigil uninstall    Refresh the repo profile · remove sigil (--keep-data keeps runs)

${c.bold('Run work')}
  sigil run "goal"                Plan, show the ghost run, ask to approve, then execute
  sigil plan "goal"               Plan only (prints the ghost run)
  sigil ghost [run]               Predicted files, cost and risks for a planned run
  sigil approve [run] [--task t2] Approve a run, or one risky task (sigil reject --task t2 skips it)
  sigil resume [run]              Continue a paused, waiting or interrupted run
  sigil fix --issue 12 | --ci     Ticket-to-Fix from a GitHub issue, failing CI, --linear or --jira
  sigil address-review <pr>       Turn PR review comments into a run
  sigil recipe run perf-sweep     Run a recipe (sigil recipe list)

${c.bold('Watch and steer')}
  sigil status [run] · sigil watch [run] · sigil runs
  sigil steer <run> <task> "do X instead" · sigil skip <run> <task>
  sigil pause [run] · sigil stop [run] · sigil kill [--off]
  sigil console                   Local web console (approve from your phone over your LAN with --host 0.0.0.0)

${c.bold('Results')}
  sigil receipt [run] [task]      Receipt with diff, checks, review, claim check and cost (--open for HTML)
  sigil explain [run]             Plain-English account of the run
  sigil merge [run] · sigil pr [run] · sigil rollback [run] [--task t1] · sigil clean [run|--finished]
  sigil replay [run] · sigil fork <run> [--at sha] · sigil compare <a> <b>

${c.bold('Knowledge and cost')}
  sigil memory list|search|add|edit|rm|prune · sigil rules
  sigil decisions [query] · sigil decide "X" --why "Y"
  sigil stats · sigil spend · sigil map

${c.bold('Security and trust')}
  sigil audit verify|export · sigil sbom · sigil keygen · sigil trust <key.pub.pem>
  sigil plugin new|validate|sign|install|list|rm

${c.bold('Automation')}
  sigil schedule add|list|rm|run-due|workflow · sigil eval · sigil bench · sigil mcp

Global flags: --cwd <dir>, --json, --help. Docs: https://github.com/aijacob/sigil`;

function resolveRoot(cwd) {
  const start = resolve(cwd || process.cwd());
  const root = repoRoot(start);
  if (!root) throw new SigilError('NOT_A_REPO', `${start} is not inside a git repository. Run \`git init\` (and make a first commit) first.`);
  return resolve(root);
}

function requireInit(root) {
  if (!existsSync(join(sigilDir(root), 'config.json'))) throw new SigilError('NOT_INITIALISED', 'sigil is not set up in this repo yet. Run `sigil init`.');
}

async function confirm(question, { yes = false } = {}) {
  if (yes) return true;
  if (!process.stdin.isTTY) {
    out(c.gray(`${question} Not confirmed: there is no terminal to ask in. Pass --yes to confirm.`));
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await rl.question(`${question} ${c.gray('[y/N]')} `)).trim().toLowerCase();
    return a === 'y' || a === 'yes';
  } finally {
    rl.close();
  }
}

function runIdArg(root, v) {
  if (v) return assertId(v, 'run id');
  const id = latestRunId(root);
  if (!id) throw new SigilError('NO_RUNS', 'No runs yet. Start one with `sigil run "your goal"`.');
  return id;
}

function parseParams(list) {
  const params = {};
  for (const p of list || []) {
    const i = p.indexOf('=');
    if (i < 1) throw new SigilError('BAD_PARAM', `--param expects key=value, got "${p}"`);
    params[p.slice(0, i)] = p.slice(i + 1);
  }
  return params;
}

function eventLine(e) {
  const bits = [c.gray(e.ts.slice(11, 19)), e.type];
  if (e.taskId) bits.push(c.bold(e.taskId));
  if (e.tool) bits.push(c.gray(`${e.tool}${e.target ? ' ' + String(e.target).slice(0, 80) : ''}`));
  if (e.label) bits.push(c.gray(e.label));
  if (e.sha) bits.push(c.gray(e.sha.slice(0, 10)));
  if (e.reason) bits.push(c.yellow(e.reason));
  if (e.status) bits.push(colorStatus(e.status));
  return bits.join('  ');
}

async function execute(root, runId, { quiet = false, waitForApprovals = false } = {}) {
  const ac = new AbortController();
  const onSig = () => {
    if (!quiet) err(`\n${sym.warn} Stopping. Running agents are being stopped; resume later with \`sigil resume ${runId}\`.`);
    ac.abort('interrupted');
  };
  process.once('SIGINT', onSig);
  try {
    const interesting = new Set(['task.started', 'task.verifying', 'task.reviewing', 'task.retry', 'task.done', 'task.failed', 'task.receipt', 'task.loop_detected', 'task.needs_approval', 'task.skipped', 'tournament.result', 'merge.conflict', 'merge.resolved', 'run.final_checks', 'run.finished', 'provider.failover', 'run.budget_exhausted']);
    const run = await executeRun(root, runId, { signal: ac.signal, waitForApprovals, onEvent: (e) => !quiet && interesting.has(e.type) && out(eventLine(e)) });
    if (!quiet) {
      out('');
      out(renderRun(run));
    }
    return run;
  } finally {
    process.removeListener('SIGINT', onSig);
  }
}

async function planAndMaybeRun(root, planOpts, flags, { execute: doExecute = true } = {}) {
  const run = await planRun(root, planOpts);
  const cfg = loadConfig(root);
  if (flags.json && !doExecute) return out(JSON.stringify({ run: run.id, ghost: ghostRun(root, run, cfg) }, null, 2));
  out(renderGhost(ghostRun(root, run, cfg), run));
  out('');
  if (!doExecute) {
    out(c.gray(`Planned ${run.id}. ${run.approved ? `Start it with \`sigil resume ${run.id}\`.` : `Approve with \`sigil approve ${run.id}\`, then \`sigil resume ${run.id}\`.`}`));
    return run;
  }
  if (!run.approved) {
    const ok = await confirm(`Approve and start ${run.id}?`, { yes: flags.yes });
    if (!ok) {
      out(c.gray(`Not started. Approve later with \`sigil approve ${run.id}\` and start with \`sigil resume ${run.id}\`.`));
      return run;
    }
    approve(root, run.id, { by: flags.yes ? 'user (--yes)' : 'user' });
  }
  return execute(root, run.id, { quiet: flags.quiet, waitForApprovals: flags['wait-approvals'] });
}

function printReceiptPaths(root, runId, name) {
  const p = receiptPaths(root, runId, name);
  out(`${c.gray('Receipt:')} ${p.html}`);
}

function openFile(target) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  try {
    spawn(cmd, [target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch {
    out(target);
  }
}

const COMMANDS = {
  async help() {
    out(HELP);
  },
  async version() {
    out(VERSION);
  },

  async init(args, flags) {
    const root = resolveRoot(flags.cwd);
    const opts = parseArgs({ args, options: { 'no-mcp': { type: 'boolean' }, 'no-agents': { type: 'boolean' }, 'guard-all': { type: 'boolean' }, statusline: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' } }, allowPositionals: false }).values;
    const plan = planInstall(root, { mcp: !opts['no-mcp'], agents: !opts['no-agents'], guardAll: opts['guard-all'], statusline: opts.statusline });
    out(`${c.bold('sigil init')} in ${root}`);
    out(`Detected: ${plan.profile.primaryLanguage}${plan.profile.frameworks.length ? ` · ${plan.profile.frameworks.join(', ')}` : ''} · tests: ${plan.profile.commands.test.join(', ') || c.yellow('none found')}`);
    out('');
    out('Changes:');
    for (const ch of plan.changes) {
      const tag = { create: c.green('create'), update: c.cyan('update'), merge: c.cyan('merge '), skip: c.gray('skip  ') }[ch.action];
      out(`  ${tag} ${ch.path}${ch.merge ? c.gray(` (adds ${ch.merge.pointer.join('.')})`) : ''}${ch.reason ? c.gray(` (${ch.reason})`) : ''}`);
    }
    out(c.gray('  Nothing outside this repository is changed. Undo everything with `sigil uninstall`.'));
    if (opts['dry-run']) return;
    const ok = await confirm('Apply these changes?', { yes: opts.yes });
    if (!ok) return out(c.gray('Nothing changed.'));
    const res = applyInstall(root, plan);
    out(`${sym.ok} sigil is set up (${res.applied.length} changes). Next: ${c.bold('sigil doctor')}, then ${c.bold('sigil run "your goal"')}.`);
  },

  async uninstall(args, flags) {
    const root = resolveRoot(flags.cwd);
    const opts = parseArgs({ args, options: { force: { type: 'boolean' }, 'keep-data': { type: 'boolean' }, 'purge-branches': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' } } }).values;
    const ok = await confirm(`Remove sigil from ${root}${opts['keep-data'] ? ' (keeping .sigil data)' : ' including .sigil data (runs, memory, receipts)'}?`, { yes: opts.yes });
    if (!ok) return out(c.gray('Nothing changed.'));
    const r = uninstall(root, { force: opts.force, keepData: opts['keep-data'], purgeBranches: opts['purge-branches'] });
    for (const x of r.removed) out(`${sym.ok} removed ${x}`);
    for (const k of r.kept) out(`${sym.warn} kept ${k.path}: ${k.reason}`);
  },

  async scan(args, flags) {
    const root = resolveRoot(flags.cwd);
    requireInit(root);
    const p = scanRepo(root);
    saveProfile(root, p);
    if (flags.json) return out(JSON.stringify(p, null, 2));
    out(`${sym.ok} Profile updated: ${p.fileCount} files, ${p.primaryLanguage}, commands: ${Object.entries(p.commands).filter(([, v]) => v.length).map(([k, v]) => `${k}=${v.join('|')}`).join(', ') || 'none'}`);
  },

  async doctor(args, flags) {
    const root = resolveRoot(flags.cwd);
    const d = doctor(root);
    if (flags.json) return out(JSON.stringify(d, null, 2));
    for (const i of d.items) {
      const icon = i.status === 'ok' ? sym.ok : i.status === 'warn' ? sym.warn : sym.fail;
      out(`${icon} ${i.name}: ${i.detail}${i.fix && i.status !== 'ok' ? c.gray(`  → ${i.fix}`) : ''}`);
    }
    if (d.features.length) {
      out('');
      out(c.bold('Active features'));
      for (const f of d.features) out(`  ${f}`);
    }
    if (d.overhead) {
      out('');
      out(c.bold('Token overhead per task (estimate)'));
      out(`  role prompt ${fmtTokens(d.overhead.rolePromptTokens)} · rules ${fmtTokens(d.overhead.rulesTokens)} · memory up to ${fmtTokens(d.overhead.memoryBudgetTokens)} · file context up to ${fmtTokens(d.overhead.contextBudgetTokens)}`);
      out(c.gray(`  ${d.overhead.note}`));
    }
    if (d.items.some((i) => i.status === 'fail')) process.exitCode = 1;
  },

  async plan(args, flags) {
    return COMMANDS.run(args, flags, { execute: false });
  },

  async run(args, flags, extra = {}) {
    const root = resolveRoot(flags.cwd);
    requireInit(root);
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        budget: { type: 'string' },
        tournament: { type: 'string' },
        'spec-first': { type: 'boolean' },
        'model-plan': { type: 'boolean' },
        'text-plan': { type: 'boolean' },
        auto: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        quiet: { type: 'boolean', short: 'q' },
        'wait-approvals': { type: 'boolean' },
        file: { type: 'string', short: 'f' },
      },
    });
    Object.assign(flags, values);
    const first = positionals[0];
    if (first && /^run-[a-z0-9]+-[a-f0-9]+$/.test(first) && positionals.length === 1) {
      const run = loadRun(root, first);
      if (!run.approved) {
        const ok = await confirm(`Approve and start ${run.id}?`, { yes: values.yes });
        if (!ok) throw new SigilError('NEEDS_APPROVAL', `Run ${run.id} needs approval: sigil approve ${run.id}`);
        approve(root, run.id, { by: values.yes ? 'user (--yes)' : 'user' });
      }
      return execute(root, run.id, { quiet: values.quiet, waitForApprovals: values['wait-approvals'] });
    }
    let brief = positionals.join(' ').trim();
    if (values.file) brief = readFileSync(resolve(values.file), 'utf8');
    if (!brief && !process.stdin.isTTY) {
      const chunks = [];
      for await (const ch of process.stdin) chunks.push(ch);
      brief = Buffer.concat(chunks).toString('utf8').trim();
    }
    if (!brief) throw new SigilError('NO_BRIEF', 'Describe the work: sigil run "add rate limiting to the login endpoint"');
    const budgetUsd = values.budget !== undefined ? Number(values.budget) : null;
    if (budgetUsd !== null && !(budgetUsd > 0)) throw new SigilError('BAD_BUDGET', '--budget must be a positive number of dollars.');
    const tournament = values.tournament !== undefined ? Number(values.tournament) : 0;
    if (tournament && !(Number.isInteger(tournament) && tournament >= 2 && tournament <= 4)) throw new SigilError('BAD_TOURNAMENT', '--tournament takes 2, 3 or 4 variants.');
    const planOpts = { brief, budgetUsd, tournament, specFirst: values['spec-first'], planner: values['model-plan'] ? 'model' : values['text-plan'] ? 'text' : 'auto', mode: values.auto ? 'auto' : undefined };
    return planAndMaybeRun(root, planOpts, flags, { execute: extra.execute !== false });
  },

  async ghost(args, flags) {
    const root = resolveRoot(flags.cwd);
    const id = runIdArg(root, args[0]);
    const run = loadRun(root, id);
    const g = ghostRun(root, run, loadConfig(root));
    if (flags.json) return out(JSON.stringify(g, null, 2));
    out(renderGhost(g, run));
  },

  async approve(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { task: { type: 'string', multiple: true } } });
    const id = runIdArg(root, positionals[0]);
    const run = loadRun(root, id);
    if (engineAlive(run)) {
      sendControl(root, id, 'approve', { taskIds: values.task || null, by: 'user' });
      return out(`${sym.ok} Approval sent to the running engine.`);
    }
    approve(root, id, { taskIds: values.task || null });
    out(`${sym.ok} Approved ${values.task ? values.task.join(', ') + ' in ' : ''}${id}. Start with \`sigil resume ${id}\`.`);
  },

  async reject(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { task: { type: 'string', multiple: true } } });
    const id = runIdArg(root, positionals[0]);
    if (!values.task?.length) throw new SigilError('NO_TASK', 'Name the task to reject with --task t2.');
    if (engineAlive(loadRun(root, id))) sendControl(root, id, 'reject', { taskIds: values.task });
    else {
      updateRun(root, id, (run) => {
        for (const t of values.task) if (run.tasks[t]?.status === 'needs_approval') Object.assign(run.tasks[t], { status: 'skipped', note: 'rejected by a person' });
      });
      audit(root, 'user', 'run.reject', { runId: id, taskIds: values.task });
    }
    out(`${sym.ok} Rejected ${values.task.join(', ')}.`);
  },

  async resume(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { quiet: { type: 'boolean', short: 'q' }, 'wait-approvals': { type: 'boolean' } } });
    const id = runIdArg(root, positionals[0]);
    const run = loadRun(root, id);
    if (engineAlive(run)) return out(`${sym.warn} ${id} is already running (pid ${run.pid}).`);
    return execute(root, id, { quiet: values.quiet, waitForApprovals: values['wait-approvals'] });
  },

  async status(args, flags) {
    const root = resolveRoot(flags.cwd);
    if (!listRuns(root).length) return out(c.gray('No runs yet.'));
    const id = runIdArg(root, args[0]);
    const run = loadRun(root, id);
    if (flags.json) return out(JSON.stringify(run, null, 2));
    out(renderRun(run, { alive: engineAlive(run) }));
  },

  async watch(args, flags) {
    const root = resolveRoot(flags.cwd);
    const id = runIdArg(root, args[0]);
    const draw = () => {
      const run = loadRun(root, id);
      process.stdout.write('\x1b[2J\x1b[H');
      out(renderRun(run, { alive: engineAlive(run) }));
      const ev = readEvents(root, id).slice(-12);
      out('');
      for (const e of ev) out(eventLine(e));
      out(c.gray('\nWatching. Ctrl+C to exit (the run keeps going).'));
      return run;
    };
    await new Promise((resolveWatch) => {
      const t = setInterval(() => {
        const run = draw();
        if (['done', 'failed', 'partial', 'stopped', 'cancelled'].includes(run.status) && !engineAlive(run)) {
          clearInterval(t);
          resolveWatch();
        }
      }, 1000);
      process.once('SIGINT', () => {
        clearInterval(t);
        resolveWatch();
      });
      draw();
    });
  },

  async runs(args, flags) {
    const root = resolveRoot(flags.cwd);
    const runs = listRuns(root);
    if (flags.json) return out(JSON.stringify(runs.map((r) => ({ id: r.id, status: r.status, brief: r.brief, costUsd: r.totals?.costUsd })), null, 2));
    if (!runs.length) return out(c.gray('No runs yet.'));
    for (const r of runs.slice(0, 30)) {
      const states = Object.values(r.tasks);
      out(`${c.gray(r.id)}  ${colorStatus(r.status).padEnd(stripAnsi(colorStatus(r.status)).length + Math.max(0, 15 - r.status.length))} ${states.filter((s) => s.status === 'done').length}/${states.length}  ${usd(r.totals?.costUsd).padStart(7)}  ${briefTitle(r.brief).slice(0, 70)}`);
    }
  },

  async stop(args, flags) {
    const root = resolveRoot(flags.cwd);
    const id = runIdArg(root, args[0]);
    const run = loadRun(root, id);
    if (!engineAlive(run)) return out(`${sym.warn} ${id} is not running (${run.status}), so there is nothing to stop.`);
    sendControl(root, id, 'stop');
    out(`${sym.ok} Stop sent to ${id}. Running agents stop and their work so far is kept on their branches.`);
  },

  async pause(args, flags) {
    const root = resolveRoot(flags.cwd);
    const id = runIdArg(root, args[0]);
    const run = loadRun(root, id);
    if (!engineAlive(run)) return out(`${sym.warn} ${id} is not running (${run.status}), so there is nothing to pause.`);
    sendControl(root, id, 'pause');
    out(`${sym.ok} ${id} will pause after the tasks now running finish. Continue with \`sigil resume ${id}\`.`);
  },

  async steer(args, flags) {
    const root = resolveRoot(flags.cwd);
    const [runId, taskId, ...rest] = args;
    if (!runId || !taskId || !rest.length) throw new SigilError('USAGE', 'Usage: sigil steer <run> <task> "what to do differently"');
    const id = assertId(runId, 'run id');
    const tid = assertId(taskId, 'task id');
    const guidance = rest.join(' ');
    const run = loadRun(root, id);
    if (!run.tasks[tid]) throw new SigilError('NOT_FOUND', `No task ${tid} in ${id}`);
    if (engineAlive(run)) {
      sendControl(root, id, 'steer', { taskId: tid, guidance });
      return out(`${sym.ok} Guidance sent. ${tid} restarts with it.`);
    }
    updateRun(root, id, (r) => {
      r.tasks[tid].guidance = [...(r.tasks[tid].guidance || []), guidance];
      if (['stuck', 'failed'].includes(r.tasks[tid].status)) Object.assign(r.tasks[tid], { status: 'pending', note: 'restarted with guidance', question: null });
    });
    audit(root, 'user', 'run.steer', { runId: id, taskId: tid });
    out(`${sym.ok} Guidance saved for ${tid}. Continue with \`sigil resume ${id}\`.`);
  },

  async skip(args, flags) {
    const root = resolveRoot(flags.cwd);
    const [runId, taskId] = args;
    const id = assertId(runId, 'run id');
    const tid = assertId(taskId, 'task id');
    const run = loadRun(root, id);
    if (!run.tasks[tid]) throw new SigilError('NOT_FOUND', `No task ${tid} in ${id}`);
    if (engineAlive(run)) sendControl(root, id, 'skip', { taskId: tid });
    else {
      updateRun(root, id, (r) => Object.assign(r.tasks[tid], { status: 'skipped', note: 'skipped by a person' }) && r);
      audit(root, 'user', 'run.skip', { runId: id, taskId: tid });
    }
    out(`${sym.ok} Skipped ${tid}.`);
  },

  async kill(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values } = parseArgs({ args, options: { off: { type: 'boolean' }, reason: { type: 'string' } } });
    if (values.off) {
      setKillSwitch(root, false);
      return out(`${sym.ok} Kill switch off. Agents may act again.`);
    }
    setKillSwitch(root, true, values.reason || 'turned on from the CLI');
    for (const r of listRuns(root)) if (engineAlive(r)) sendControl(root, r.id, 'stop', { by: 'kill switch' });
    out(`${sym.ok} Kill switch ON. Every agent tool call is now blocked and running work is stopping. Turn off with \`sigil kill --off\`.`);
  },

  async receipt(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { open: { type: 'boolean' }, md: { type: 'boolean' } } });
    const id = runIdArg(root, positionals[0]);
    const name = positionals[1] ? assertId(positionals[1], 'task id') : 'run';
    const p = receiptPaths(root, id, name);
    if (!existsSync(p.json)) {
      const what = name === 'run' ? `No run receipt for ${id} yet` : `No receipt for task ${name} in ${id} yet`;
      throw new SigilError('NOT_FOUND', `${what}. Receipts are written when work finishes; see progress with \`sigil status ${id}\`.`);
    }
    if (flags.json) return out(readFileSync(p.json, 'utf8'));
    if (values.open) {
      openFile(p.html);
      return out(p.html);
    }
    out(readFileSync(p.md, 'utf8'));
    if (!values.md) printReceiptPaths(root, id, name);
  },

  async 'verify-receipt'(args) {
    if (!args[0]) throw new SigilError('USAGE', 'Usage: sigil verify-receipt <receipt.json>');
    const r = JSON.parse(readFileSync(resolve(args[0]), 'utf8'));
    if (verifyReceiptIntegrity(r)) out(`${sym.ok} Receipt is intact (hash ${r.integrity.hash.slice(0, 16)}…).`);
    else {
      out(`${sym.fail} Receipt was modified after it was written.`);
      process.exitCode = 1;
    }
  },

  async explain(args, flags) {
    const root = resolveRoot(flags.cwd);
    out(explainRun(root, runIdArg(root, args[0])));
  },

  async merge(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { yes: { type: 'boolean', short: 'y' } } });
    const id = runIdArg(root, positionals[0]);
    const m = mergeRun(root, id, { allowProtected: values.yes });
    out(`${sym.ok} Merged ${id} into ${m.branch} (${m.sha.slice(0, 12)}). Undo with \`sigil rollback ${id}\`.`);
  },

  async pr(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { draft: { type: 'boolean' }, title: { type: 'string' } } });
    const id = runIdArg(root, positionals[0]);
    const pr = await prRun(root, id, { draft: values.draft, title: values.title });
    out(`${sym.ok} Pull request: ${pr.url}`);
  },

  async rollback(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { task: { type: 'string' }, yes: { type: 'boolean', short: 'y' } } });
    const id = runIdArg(root, positionals[0]);
    const ok = await confirm(values.task ? `Revert task ${values.task} from ${id}'s result branch?` : `Roll back ${id}?`, { yes: values.yes });
    if (!ok) return out(c.gray('Nothing changed.'));
    const r = rollbackRun(root, id, { taskId: values.task ? assertId(values.task, 'task id') : null });
    if (flags.json) return out(JSON.stringify(r, null, 2));
    if (r.reverted === 'merge') out(`${sym.ok} Reverted the merge of ${id}${r.sha ? ` with commit ${r.sha.slice(0, 12)}` : ''}.`);
    else if (r.reverted === 'branches') out(`${sym.ok} Removed ${r.removed?.length ?? 0} branch${r.removed?.length === 1 ? '' : 'es'} from ${id}; nothing had been merged.`);
    else out(`${sym.ok} Reverted task ${r.reverted} on ${id}'s result branch.`);
  },

  async clean(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { finished: { type: 'boolean' } } });
    const ids = values.finished ? listRuns(root).filter((r) => ['done', 'failed', 'partial', 'stopped', 'cancelled'].includes(r.status) && !engineAlive(r)).map((r) => r.id) : [runIdArg(root, positionals[0])];
    for (const id of ids) {
      const removed = cleanRun(root, id);
      out(`${sym.ok} ${id}: removed ${removed.length} task branches (result branch kept)`);
    }
  },

  async replay(args, flags) {
    const root = resolveRoot(flags.cwd);
    const id = runIdArg(root, args[0]);
    const events = readEvents(root, id);
    if (flags.json) return out(JSON.stringify(events, null, 2));
    for (const e of events) out(`${c.gray(String(e.seq).padStart(4))} ${eventLine(e)}`);
    out(c.gray(`\nFork from any checkpoint: sigil fork ${id} --at <sha>`));
  },

  async fork(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { at: { type: 'string' }, brief: { type: 'string' }, auto: { type: 'boolean' } } });
    const id = runIdArg(root, positionals[0]);
    const run = await forkRun(root, id, { at: values.at, brief: values.brief, mode: values.auto ? 'auto' : undefined });
    out(renderGhost(ghostRun(root, run, loadConfig(root)), run));
    out(c.gray(`\nForked into ${run.id}. ${run.approved ? `Start with \`sigil resume ${run.id}\`.` : `Approve with \`sigil approve ${run.id}\`.`}`));
  },

  async compare(args, flags) {
    const root = resolveRoot(flags.cwd);
    if (args.length < 2) throw new SigilError('USAGE', 'Usage: sigil compare <run-a> <run-b>');
    const r = compareRuns(root, assertId(args[0], 'run id'), assertId(args[1], 'run id'));
    if (flags.json) return out(JSON.stringify(r, null, 2));
    const row = (label, k, f = (x) => String(x ?? 'n/a')) => out(`${label.padEnd(22)} ${f(r.a[k]).padEnd(22)} ${f(r.b[k])}`);
    out(`${''.padEnd(22)} ${c.bold(r.a.id.padEnd(22))} ${c.bold(r.b.id)}`);
    row('Status', 'status');
    row('Tasks done', 'tasksDone', (x) => String(x));
    row('Cost', 'costUsd', usd);
    row('Time', 'durationMs', fmtDuration);
    row('Avg review score', 'avgReview');
    row('Files changed', 'filesChanged');
    row('Final checks passed', 'finalChecksPassed');
  },

  async fix(args, flags) {
    const root = resolveRoot(flags.cwd);
    requireInit(root);
    const { values } = parseArgs({ args, options: { issue: { type: 'string' }, linear: { type: 'string' }, jira: { type: 'string' }, ci: { type: 'string' }, 'last-ci': { type: 'boolean' }, budget: { type: 'string' }, pr: { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, auto: { type: 'boolean' }, label: { type: 'string' } } });
    if (values.label) {
      const issues = await labelledIssues(root, values.label);
      if (!issues.length) return out(c.gray(`No open issues labelled "${values.label}".`));
      for (const i of issues) {
        out(c.bold(`\n${i.id} ${i.title}`));
        await COMMANDS.fix(['--issue', String(i.number), ...(values.pr ? ['--pr'] : []), ...(values.yes ? ['--yes'] : []), ...(values.auto ? ['--auto'] : [])], flags);
      }
      return;
    }
    const sel = { issue: values.issue, linear: values.linear, jira: values.jira, ci: values['last-ci'] ? true : values.ci };
    const { run, injection } = await planFromTicket(root, sel, { budgetUsd: values.budget ? Number(values.budget) : null, mode: values.auto ? 'auto' : undefined });
    if (injection.risk !== 'none') out(`${sym.warn} ${c.yellow(`The ticket text contains instruction-like content (${injection.signals.join(', ')}). It is passed to agents strictly as data.`)}`);
    out(renderGhost(ghostRun(root, run, loadConfig(root)), run));
    out('');
    if (!run.approved) {
      const ok = await confirm(`Approve and start ${run.id}?`, { yes: values.yes });
      if (!ok) return out(c.gray(`Not started. Approve with \`sigil approve ${run.id}\`.`));
      approve(root, run.id);
    }
    const done = await execute(root, run.id, {});
    if (values.pr && ['done', 'partial'].includes(done.status)) {
      const pr = await prRun(root, run.id, {});
      out(`${sym.ok} Pull request: ${pr.url}`);
    }
  },

  async 'address-review'(args, flags) {
    const root = resolveRoot(flags.cwd);
    requireInit(root);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { yes: { type: 'boolean', short: 'y' } } });
    if (!positionals[0]) throw new SigilError('USAGE', 'Usage: sigil address-review <pr-number>');
    const run = await planFromReview(root, positionals[0]);
    out(renderGhost(ghostRun(root, run, loadConfig(root)), run));
    if (!run.approved) {
      const ok = await confirm(`Approve and start ${run.id}?`, { yes: values.yes });
      if (!ok) return;
      approve(root, run.id);
    }
    await execute(root, run.id, {});
  },

  async recipe(args, flags) {
    const root = resolveRoot(flags.cwd);
    const [sub, name, ...rest] = args;
    if (!sub || sub === 'list') {
      const list = listRecipes(root);
      if (flags.json) return out(JSON.stringify(list, null, 2));
      for (const r of list) out(`${c.bold(r.name.padEnd(22))} ${r.description} ${c.gray(`(${r.origin})`)}`);
      return;
    }
    if (sub === 'show') {
      const r = getRecipe(root, name);
      return out(JSON.stringify(r, null, 2));
    }
    if (sub === 'run' || sub === 'plan') {
      requireInit(root);
      const { values } = parseArgs({ args: rest, options: { param: { type: 'string', multiple: true, short: 'p' }, budget: { type: 'string' }, yes: { type: 'boolean', short: 'y' }, auto: { type: 'boolean' }, tournament: { type: 'string' }, quiet: { type: 'boolean' } } });
      const rendered = renderRecipe(getRecipe(root, name), parseParams(values.param));
      Object.assign(flags, values);
      return planAndMaybeRun(root, { brief: rendered.brief, tasks: rendered.tasks, planner: 'text', budgetUsd: values.budget ? Number(values.budget) : null, tournament: values.tournament ? Number(values.tournament) : 0, mode: values.auto ? 'auto' : undefined, source: `recipe:${name}` }, flags, { execute: sub === 'run' });
    }
    throw new SigilError('USAGE', 'Usage: sigil recipe list | show <name> | plan <name> | run <name> --param key=value');
  },

  async memory(args, flags) {
    const root = resolveRoot(flags.cwd);
    requireInit(root);
    const [sub, ...rest] = args;
    const cfg = loadConfig(root);
    if (!sub || sub === 'list') {
      const all = allMemory(root);
      if (flags.json) return out(JSON.stringify(all, null, 2));
      if (!all.length) return out(c.gray('Memory is empty. Add with: sigil memory add "We use pnpm, never npm"'));
      for (const m of all) out(`${c.gray(m.id)} ${c.cyan(m.source.padEnd(6))} ${m.scope === 'team' ? c.magenta('team ') : ''}${m.text}${m.injectionRisk && m.injectionRisk !== 'none' ? c.yellow(' [flagged]') : ''}`);
      return;
    }
    if (sub === 'search') {
      for (const m of searchMemory(root, rest.join(' '), { limit: 20 })) out(`${c.gray(m.id)} ${c.gray(m.score.toFixed(2))} ${m.text}`);
      return;
    }
    if (sub === 'add') {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { team: { type: 'boolean' }, kind: { type: 'string' }, ttl: { type: 'string' } } });
      const r = addMemory(root, { text: positionals.join(' '), source: 'user', kind: values.kind, scope: values.team ? 'team' : 'local', ttlDays: values.ttl ? Number(values.ttl) : undefined }, cfg);
      out(`${sym.ok} ${r.action} ${r.entry.id}${r.entry.redacted ? c.yellow(` (${r.entry.redacted} secret(s) redacted)`) : ''}`);
      return;
    }
    if (sub === 'edit') {
      const [id, ...text] = rest;
      updateMemory(root, id, text.join(' '));
      return out(`${sym.ok} updated ${id}`);
    }
    if (sub === 'rm' || sub === 'delete') {
      deleteMemory(root, rest[0]);
      return out(`${sym.ok} deleted ${rest[0]}`);
    }
    if (sub === 'prune') return out(`${sym.ok} pruned ${pruneMemory(root)} expired entries`);
    throw new SigilError('USAGE', 'Usage: sigil memory list | search <q> | add <text> [--team] | edit <id> <text> | rm <id> | prune');
  },

  async decisions(args, flags) {
    const root = resolveRoot(flags.cwd);
    const list = args.length ? searchDecisions(root, args.join(' '), 30) : listDecisions(root).slice(-30).reverse();
    if (flags.json) return out(JSON.stringify(list, null, 2));
    if (!list.length) return out(c.gray('No decisions logged yet.'));
    for (const d of list) out(`${c.gray(d.ts.slice(0, 10))} ${c.bold(d.decision)}\n    ${c.gray('why:')} ${d.why} ${c.gray(`(${d.by}${d.runId ? `, ${d.runId}` : ''})`)}`);
  },

  async decide(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { why: { type: 'string' } } });
    const d = logDecision(root, { decision: positionals.join(' '), why: values.why || '', by: 'user' });
    out(`${sym.ok} logged ${d.id}`);
  },

  async rules(args, flags) {
    const root = resolveRoot(flags.cwd);
    const [sub, ...rest] = args;
    if (!sub || sub === 'list') {
      const approved = approvedRules(root);
      const proposed = listProposed(root);
      out(c.bold('Approved rules (given to every agent)'));
      for (const r of approved) out(`  - ${r}`);
      if (!approved.length) out(c.gray('  none'));
      out(c.bold('\nProposed by reviews (approve to activate)'));
      for (const r of proposed) out(`  ${c.gray(r.id)} ${r.text}`);
      if (!proposed.length) out(c.gray('  none'));
      return;
    }
    if (sub === 'approve') return out(`${sym.ok} approved: ${approveRule(root, rest[0]).text}`);
    if (sub === 'reject') {
      rejectRule(root, rest[0]);
      return out(`${sym.ok} rejected ${rest[0]}`);
    }
    if (sub === 'add') return out(`${sym.ok} added: ${addApprovedRule(root, rest.join(' '))}`);
    throw new SigilError('USAGE', 'Usage: sigil rules list | approve <id> | reject <id> | add <text>');
  },

  async stats(args, flags) {
    const root = resolveRoot(flags.cwd);
    const s = stats(root);
    if (flags.json) return out(JSON.stringify(s, null, 2));
    if (!s.length) return out(c.gray('No outcomes recorded yet.'));
    out(`${'Task type'.padEnd(12)} ${'Tier'.padEnd(8)} ${'Runs'.padStart(5)} ${'Success'.padStart(8)} ${'Avg cost'.padStart(9)}`);
    for (const r of s.sort((a, b) => a.type.localeCompare(b.type))) out(`${r.type.padEnd(12)} ${String(r.tier).padEnd(8)} ${String(r.runs).padStart(5)} ${(`${Math.round((r.successes / r.runs) * 100)}%`).padStart(8)} ${usd(r.avgCost).padStart(9)}`);
    out(c.gray('\nThe router picks the cheapest tier whose success rate is within 5 points of the best, after 3 runs per tier.'));
  },

  async spend(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values } = parseArgs({ args, options: { since: { type: 'string' } } });
    const r = spendReport(root, { since: values.since });
    if (flags.json) return out(JSON.stringify(r, null, 2));
    if (!r.calls) return out('No spend recorded yet. Costs appear here once agents run.');
    out(`${c.bold('Total')} ${usd(r.total)} over ${r.calls} call${r.calls === 1 ? '' : 's'}`);
    const section = (title, m) => {
      if (!Object.keys(m).length) return;
      out(c.bold(`\n${title}`));
      for (const [k, v] of Object.entries(m).sort((a, b) => b[1].costUsd - a[1].costUsd).slice(0, 15)) out(`  ${k.padEnd(28)} ${usd(v.costUsd).padStart(9)}  ${String(v.calls).padStart(4)} calls  overhead ${fmtTokens(v.overheadTokens)} tok${v.unknownCost ? c.gray(` · ${v.unknownCost} without reported cost`) : ''}`);
    };
    section('By month', r.byMonth);
    section('By task type', r.byType);
    section('By purpose', r.byPurpose);
    section('By model', r.byModel);
  },

  async audit(args, flags) {
    const root = resolveRoot(flags.cwd);
    const [sub] = args;
    if (!sub || sub === 'verify') {
      const v = verifyAudit(root);
      if (v.ok) out(`${sym.ok} Audit chain intact: ${v.count} records, head ${v.head.slice(0, 16)}…`);
      else {
        out(`${sym.fail} Audit chain broken at record ${v.brokenAt}: ${v.reason}`);
        process.exitCode = 1;
      }
      return;
    }
    if (sub === 'export') {
      const { values } = parseArgs({ args: args.slice(1), options: { format: { type: 'string' }, out: { type: 'string' } } });
      const text = exportAudit(root, values.format === 'csv' ? 'csv' : 'json');
      if (values.out) {
        writeFileSync(resolve(values.out), text);
        return out(`${sym.ok} wrote ${values.out}`);
      }
      return process.stdout.write(text);
    }
    throw new SigilError('USAGE', 'Usage: sigil audit verify | export [--format csv|json] [--out file]');
  },

  async map(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values } = parseArgs({ args, options: { depth: { type: 'string' }, open: { type: 'boolean' } } });
    const { map, files } = writeMap(root, { depth: values.depth ? Number(values.depth) : 2 });
    out(`${sym.ok} Mapped ${map.modules.length} modules from ${map.codeFiles} code files.`);
    for (const f of files) out(`  ${f}`);
    if (values.open) openFile(files[0]);
  },

  async console(args, flags) {
    const root = resolveRoot(flags.cwd);
    requireInit(root);
    const { values } = parseArgs({ args, options: { port: { type: 'string' }, host: { type: 'string' }, open: { type: 'boolean' } } });
    const host = values.host || '127.0.0.1';
    const { url } = await startConsole(root, { port: values.port ? Number(values.port) : 7456, host });
    out(`${sym.ok} sigil console: ${c.bold(url)}`);
    if (host !== '127.0.0.1' && host !== 'localhost') out(c.yellow('  Listening beyond this machine. Use it only on a network you trust (a private LAN or Tailscale); the link is a password.'));
    out(c.gray('  Ctrl+C to stop.'));
    if (values.open && host === '127.0.0.1') openFile(url);
    await new Promise(() => {});
  },

  async schedule(args, flags) {
    const root = resolveRoot(flags.cwd);
    requireInit(root);
    const [sub, ...rest] = args;
    if (!sub || sub === 'list') {
      const list = listSchedules(root);
      if (!list.length) return out(c.gray('No schedules. Add one: sigil schedule add nightly-tests --cron "0 2 * * *" --recipe test-gaps'));
      for (const s of list) out(`${c.bold(s.name)} ${c.gray(s.cron)} ${s.recipe ? `recipe ${s.recipe}` : `brief "${s.brief}"`} ${c.gray(`last run: ${s.lastRunAt || 'never'}`)}`);
      return;
    }
    if (sub === 'add') {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { cron: { type: 'string' }, recipe: { type: 'string' }, brief: { type: 'string' }, param: { type: 'string', multiple: true, short: 'p' }, budget: { type: 'string' } } });
      const s = addSchedule(root, { name: positionals[0], cron: values.cron, recipe: values.recipe, brief: values.brief, params: parseParams(values.param), budgetUsd: values.budget ? Number(values.budget) : null });
      out(`${sym.ok} Scheduled ${s.name} (${s.cron}). sigil has no daemon: run \`sigil schedule help\` to hook it into cron, Task Scheduler or GitHub Actions.`);
      return;
    }
    if (sub === 'rm') {
      removeSchedule(root, rest[0]);
      return out(`${sym.ok} removed ${rest[0]}`);
    }
    if (sub === 'run-due') {
      const { values } = parseArgs({ args: rest, options: { 'dry-run': { type: 'boolean' }, pr: { type: 'boolean' } } });
      const ran = await runDue(root, { dryRun: values['dry-run'] });
      if (!ran.length) return out(c.gray('Nothing due.'));
      for (const r of ran) {
        out(`${r.status === 'done' ? sym.ok : sym.warn} ${r.name}: ${r.runId || ''} ${r.status}`);
        if (values.pr && r.runId && ['done', 'partial'].includes(r.status)) {
          try {
            const pr = await prRun(root, r.runId, {});
            out(`  ${sym.ok} ${pr.url}`);
          } catch (e) {
            out(`  ${sym.warn} PR not opened: ${e.message}`);
          }
        }
      }
      return;
    }
    if (sub === 'workflow') {
      const { values } = parseArgs({ args: rest, options: { cron: { type: 'string' } } });
      out(`${sym.ok} wrote ${writeWorkflow(root, values.cron || '*/30 * * * *')}. Add ANTHROPIC_API_KEY to the repo's Actions secrets.`);
      return;
    }
    if (sub === 'help') {
      const h = localSchedulerHelp(root);
      out(c.bold('crontab (macOS/Linux):'));
      out('  ' + h.crontab);
      out(c.bold('Windows Task Scheduler:'));
      out('  ' + h.windows);
      out(c.bold('GitHub Actions:'));
      out('  sigil schedule workflow');
      return;
    }
    throw new SigilError('USAGE', 'Usage: sigil schedule list | add <name> --cron "..." --recipe <r> | rm <name> | run-due | workflow | help');
  },

  async eval(args, flags) {
    const root = resolveRoot(flags.cwd);
    requireInit(root);
    const { values } = parseArgs({ args, options: { filter: { type: 'string' }, 'update-baseline': { type: 'boolean' } } });
    const r = await runEvals(root, { filter: values.filter, updateBaseline: values['update-baseline'] });
    if (flags.json) return out(JSON.stringify(r, null, 2));
    if (!r.total) return out(c.gray('No eval cases. Add .sigil/evals/<name>.json (see docs/evals.md).'));
    for (const x of r.results) out(`${x.passed ? sym.ok : sym.fail} ${x.name}${x.failures.length ? c.gray(`  ${x.failures.join('; ')}`) : ''}`);
    out(`\n${r.passed}/${r.total} passed${r.regressions.length ? c.red(` · regressions: ${r.regressions.join(', ')}`) : ''}${r.fixed.length ? c.green(` · fixed: ${r.fixed.join(', ')}`) : ''}`);
    if (r.regressions.length) process.exitCode = 1;
  },

  async bench(args, flags) {
    const { values } = parseArgs({ args, options: { provider: { type: 'string' }, 'no-baseline': { type: 'boolean' }, filter: { type: 'string' }, budget: { type: 'string' }, out: { type: 'string' } } });
    const report = await runBench({ provider: values.provider || 'claude', baseline: !values['no-baseline'], filter: values.filter, budgetUsd: values.budget ? Number(values.budget) : 2, outDir: values.out ? resolve(values.out) : join(process.cwd(), 'bench-results'), onProgress: (s) => out(c.gray(`… ${s}`)) });
    if (flags.json) return out(JSON.stringify(report, null, 2));
    const { benchMarkdown } = await import('./extend/bench.js');
    out(benchMarkdown(report));
  },

  async sbom(args, flags) {
    const root = resolveRoot(flags.cwd);
    const { values } = parseArgs({ args, options: { out: { type: 'string' } } });
    const bom = JSON.stringify(generateSbom(root), null, 2) + '\n';
    if (values.out) {
      writeFileSync(resolve(values.out), bom);
      return out(`${sym.ok} wrote ${values.out}`);
    }
    process.stdout.write(bom);
  },

  async keygen(args) {
    const { values } = parseArgs({ args, options: { out: { type: 'string' }, name: { type: 'string' } } });
    const r = generateKeys(resolve(values.out || '.'), values.name || 'sigil');
    out(`${sym.ok} private key: ${r.privateKeyPath} ${c.yellow('(keep secret)')}`);
    out(`${sym.ok} public key:  ${r.publicKeyPath}`);
  },

  async trust(args, flags) {
    const root = resolveRoot(flags.cwd);
    if (!args[0]) throw new SigilError('USAGE', 'Usage: sigil trust <publisher.pub.pem>');
    const dir = ensureDir(join(sigilDir(root), 'trusted-keys'));
    const dest = join(dir, basename(args[0]));
    copyFileSync(resolve(args[0]), dest);
    audit(root, 'user', 'trust.add', { key: basename(args[0]) });
    out(`${sym.ok} trusting ${dest}`);
  },

  async plugin(args, flags) {
    const [sub, ...rest] = args;
    if (sub === 'new') {
      const [dir, name] = rest;
      if (!dir || !name) throw new SigilError('USAGE', 'Usage: sigil plugin new <dir> <name>');
      scaffoldPlugin(resolve(dir), name);
      return out(`${sym.ok} created plugin ${name} in ${dir}`);
    }
    if (sub === 'validate') {
      const problems = validatePlugin(resolve(rest[0] || '.'));
      if (!problems.length) return out(`${sym.ok} plugin is valid`);
      for (const p of problems) out(`${sym.fail} ${p}`);
      process.exitCode = 1;
      return;
    }
    if (sub === 'sign') {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { key: { type: 'string' } } });
      if (!values.key) throw new SigilError('USAGE', 'Usage: sigil plugin sign <dir> --key private.key.pem');
      const dir = resolve(positionals[0] || '.');
      const problems = validatePlugin(dir);
      if (problems.length) throw new SigilError('PLUGIN_INVALID', `Fix these first:\n- ${problems.join('\n- ')}`);
      const doc = signTree(dir, readFileSync(resolve(values.key), 'utf8'));
      return out(`${sym.ok} signed ${Object.keys(doc.files).length} files`);
    }
    if (sub === 'verify') {
      const v = verifyTree(resolve(rest[0] || '.'));
      if (v.ok) out(`${sym.ok} signature valid`);
      else {
        out(`${sym.fail} ${v.reason}`);
        process.exitCode = 1;
      }
      return;
    }
    const root = resolveRoot(flags.cwd);
    if (sub === 'install') {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { 'allow-unsigned': { type: 'boolean' } } });
      const r = installPlugin(root, positionals[0], { allowUnsigned: values['allow-unsigned'] });
      out(`${sym.ok} installed ${r.name} ${r.version}${r.signed ? ' (signature verified)' : c.yellow(` (UNSIGNED: ${r.warning})`)}`);
      return;
    }
    if (!sub || sub === 'list') {
      const list = listPlugins(root);
      if (!list.length) return out(c.gray('No plugins installed.'));
      for (const p of list) out(`${c.bold(p.name)} ${p.version || ''} ${p.signed ? c.green('signed') : c.yellow('unsigned')} ${c.gray(p.description || '')}`);
      return;
    }
    if (sub === 'rm') {
      removePlugin(root, rest[0]);
      return out(`${sym.ok} removed ${rest[0]}`);
    }
    throw new SigilError('USAGE', 'Usage: sigil plugin new|validate|sign|verify|install|list|rm');
  },

  async demo(args, flags) {
    const { root, brief } = createDemo();
    out(c.bold('sigil demo'));
    out(c.gray(`A throwaway shop project at ${root}. The "agent" here is sigil's scripted provider, which replays prepared edits: no AI calls and no cost.`));
    out(c.gray('Everything else is real: worktrees, tests, the review step, the claim checker, the security gate, receipts and the audit log.\n'));
    const run = await planAndMaybeRun(root, { brief, planner: 'text', mode: 'auto', source: 'demo' }, { ...flags, yes: true });
    out('');
    out(c.bold('Try next (in the demo folder):'));
    out(`  cd "${root}"`);
    out(`  sigil receipt ${run.id} t1 --open   ${c.gray('# the receipt page')}`);
    out(`  sigil explain ${run.id}`);
    out(`  sigil replay ${run.id}`);
    out(`  sigil console                      ${c.gray('# the web console')}`);
    out(`  sigil merge ${run.id} --yes`);
  },

  async mcp() {
    await startMcpServer(process.cwd());
  },

  async hook(args) {
    if (args[0] !== 'guard') throw new SigilError('USAGE', 'Usage: sigil hook guard');
    process.exitCode = await runGuardHook();
  },

  async statusline(args, flags) {
    try {
      const root = repoRoot(resolve(flags.cwd || process.cwd()));
      out(root ? statusLine(root) : 'sigil ▸ not a repo');
    } catch {
      out('sigil');
    }
  },
};

const ALIASES = { '-h': 'help', '--help': 'help', '-v': 'version', '--version': 'version', ls: 'runs', show: 'status' };

export async function main(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cwd') flags.cwd = argv[++i];
    else if (a.startsWith('--cwd=')) flags.cwd = a.slice(6);
    else if (a === '--json') flags.json = true;
    else if ((a === '--help' || a === '-h') && rest.length) flags.help = true;
    else rest.push(a);
  }
  const name = ALIASES[rest[0]] || rest[0] || 'help';
  const cmd = COMMANDS[name];
  if (!cmd) {
    err(`${sym.fail} Unknown command "${rest[0]}". Run \`sigil help\`.`);
    process.exitCode = 2;
    return;
  }
  if (flags.help) {
    out(HELP);
    return;
  }
  try {
    await cmd(rest.slice(1), flags);
  } catch (e) {
    if (e instanceof SigilError) {
      err(`${sym.fail} ${e.message}`);
      process.exitCode = 1;
    } else if (e?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || e?.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || e?.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
      err(`${sym.fail} ${e.message}. Run \`sigil help\`.`);
      process.exitCode = 2;
    } else {
      err(`${sym.fail} Unexpected error: ${e?.stack || e}`);
      err(c.gray('Please report this at https://github.com/aijacob/sigil/issues'));
      process.exitCode = 1;
    }
  }
}

