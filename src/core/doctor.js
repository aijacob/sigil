import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { runSync, which, splitCommand } from '../util/exec.js';
import { loadConfig, sigilDir } from './config.js';
import { loadPolicy } from '../security/policy.js';
import { loadProfile, profileCommands } from './profile.js';
import { repoRoot, gitAvailable } from './git.js';
import { verifyAudit } from '../security/audit.js';
import { killSwitchOn } from '../run/control.js';
import { readJSON, readText } from '../util/fs.js';
import { rolePrompt } from './roster.js';
import { approvedRules } from '../memory/rules.js';
import { allMemory } from '../memory/store.js';
import { channels } from '../notify/notify.js';
import { estimateTokens } from '../util/tokens.js';
import { VERSION } from '../version.js';

function version(cmd, args = ['--version']) {
  try {
    return runSync(cmd, args, { allowFail: true }).stdout.trim().split('\n')[0] || null;
  } catch {
    return null;
  }
}

/**
 * Health check. Each item is ok, warn or fail, with a fix. It also lists
 * which features are active and the token overhead sigil adds per task.
 */
export function doctor(root) {
  const items = [];
  const add = (status, name, detail, fix) => items.push({ status, name, detail, fix });
  const [major] = process.versions.node.split('.').map(Number);
  add(major >= 20 ? 'ok' : 'fail', 'Node.js', `v${process.versions.node}`, major >= 20 ? null : 'Install Node.js 20 or newer.');
  add(gitAvailable() ? 'ok' : 'fail', 'git', version('git') || 'not found', 'Install git.');
  const inRepo = Boolean(repoRoot(root));
  add(inRepo ? 'ok' : 'fail', 'Git repository', inRepo ? root : 'not a git repository', 'Run `git init` and make a first commit.');
  const installed = existsSync(join(sigilDir(root), 'config.json'));
  add(installed ? 'ok' : 'warn', 'sigil set up', installed ? '.sigil/ present' : 'not initialised', 'Run `sigil init`.');
  let cfg = null;
  try {
    cfg = loadConfig(root);
    add('ok', 'Config', `provider ${cfg.provider}, mode ${cfg.mode}, concurrency ${cfg.concurrency}`);
  } catch (err) {
    add('fail', 'Config', err.message, 'Fix .sigil/config.json.');
  }
  let policy = null;
  try {
    policy = loadPolicy(root);
    add('ok', 'Policy', `${policy.deny.paths.length} protected paths, ${policy.allow.commands.length} allowed commands, network ${policy.network ? 'on' : 'off'}`);
  } catch (err) {
    add('fail', 'Policy', err.message, 'Fix .sigil/policy.json.');
  }
  const claudeV = version(cfg?.providers?.claude?.command || 'claude');
  add(claudeV ? 'ok' : cfg?.provider === 'claude' ? 'fail' : 'warn', 'Claude Code CLI', claudeV || 'not found', 'Install Claude Code: npm install -g @anthropic-ai/claude-code');
  const codexV = which('codex') ? version('codex') : null;
  add(codexV ? 'ok' : cfg?.provider === 'codex' ? 'fail' : 'warn', 'Codex CLI (optional)', codexV || 'not found', cfg?.provider === 'codex' ? 'Install the Codex CLI.' : null);
  const ghV = which('gh') ? version('gh') : null;
  let ghAuth = false;
  if (ghV) {
    try {
      ghAuth = runSync('gh', ['auth', 'status'], { allowFail: true }).code === 0;
    } catch {
      ghAuth = false;
    }
  }
  add(ghV && ghAuth ? 'ok' : 'warn', 'GitHub CLI (for PRs and issues)', ghV ? (ghAuth ? 'signed in' : 'not signed in') : 'not found', ghV ? 'Run `gh auth login`.' : 'Install gh to use `sigil pr` and `sigil fix --issue`.');
  const profile = loadProfile(root);
  if (profile) {
    const cmds = profileCommands(profile);
    add(cmds.length ? 'ok' : 'warn', 'Verification commands', cmds.length ? cmds.join(', ') : 'none detected', 'Add test/lint commands to .sigil/profile.json so sigil can verify work.');
    for (const c of cmds) {
      try {
        const exe = splitCommand(c)[0];
        if (!which(exe)) add('warn', `Command "${c}"`, `${exe} not found on PATH`, `Install ${exe} or fix the command in .sigil/profile.json.`);
      } catch (err) {
        add('fail', `Command "${c}"`, err.message, 'Commands run without a shell; remove shell operators.');
      }
    }
  }
  if (installed) {
    const v = verifyAudit(root);
    add(v.ok ? 'ok' : 'fail', 'Audit log', v.ok ? `${v.count} records, chain intact` : `broken at record ${v.brokenAt}: ${v.reason}`, v.ok ? null : 'The audit log was modified. Keep a copy for investigation, then start a fresh log.');
  }
  add(killSwitchOn(root) ? 'warn' : 'ok', 'Kill switch', killSwitchOn(root) ? 'ON: all agent actions are blocked' : 'off', killSwitchOn(root) ? 'Run `sigil kill --off` when ready.' : null);
  const manifest = readJSON(join(sigilDir(root), 'manifest.json'), null);
  if (manifest && manifest.sigilVersion !== VERSION) add('warn', 'Version', `project set up with sigil ${manifest.sigilVersion}, running ${VERSION}`, 'Run `sigil init` again to refresh generated files.');

  const features = [];
  if (cfg) {
    features.push(`provider: ${cfg.provider}${cfg.fallbackProviders?.length ? ` (failover: ${cfg.fallbackProviders.join(', ')})` : ''}`);
    features.push(`independent reviewer: ${cfg.verify.reviewer ? 'on' : 'off'}`);
    features.push(`claim checker: ${cfg.verify.claimCheck ? 'on' : 'off'}`);
    features.push(`block on failing checks: ${cfg.verify.blockOnRed ? 'on' : 'off'}`);
    features.push(`budgets: run ${cfg.budgets.perRunUsd ?? 'none'} USD, task ${cfg.budgets.perTaskUsd ?? 'none'} USD, day ${cfg.budgets.perDayUsd ?? 'none'} USD`);
    features.push(`notifications: ${channels(cfg).join(', ') || 'none'}`);
    features.push(`telemetry export: ${cfg.telemetry.enabled && cfg.telemetry.otlpEndpoint ? cfg.telemetry.otlpEndpoint : 'off'}`);
    features.push(`offline mode: ${cfg.offline ? 'on' : 'off'}`);
  }
  let overhead = null;
  if (cfg && policy) {
    const role = estimateTokens(rolePrompt(root, 'builder', profile, policy));
    const rules = estimateTokens(approvedRules(root).join('\n'));
    const memCount = allMemory(root).length;
    overhead = {
      rolePromptTokens: role,
      rulesTokens: rules,
      memoryBudgetTokens: memCount ? cfg.memory.maxContextTokens : 0,
      contextBudgetTokens: cfg.context.maxTokens,
      note: 'Per task, sigil adds the role prompt and rules, up to the memory budget, and file context up to the context budget. Real numbers per task are in each receipt.',
    };
  }
  const claudeMd = readText(join(root, 'CLAUDE.md'), null);
  return { items, features, overhead, claudeMdLines: claudeMd ? claudeMd.split('\n').length : 0 };
}
