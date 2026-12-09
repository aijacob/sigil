import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { loadPolicy, checkPath, checkCommand } from '../security/policy.js';
import { loadProfile, profileCommands } from '../core/profile.js';
import { killSwitchOn, killReason } from '../run/control.js';
import { audit } from '../security/audit.js';
import { commandAllowed } from '../util/exec.js';

const PATH_KEYS = ['file_path', 'notebook_path', 'path'];
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const NETWORK_TOOLS = new Set(['WebFetch', 'WebSearch']);

function findRoot(start) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.sigil', 'config.json')) || existsSync(join(dir, '.sigil', 'policy.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Decide whether a tool call may run. Pure function over the hook input,
 * so it is easy to test. Returns { allow: true } or { allow: false, reason }.
 */
export function decide(input, env = process.env) {
  const tool = input?.tool_name;
  const args = input?.tool_input || {};
  const cwd = input?.cwd || process.cwd();
  const root = env.SIGIL_ROOT || findRoot(cwd);
  if (!root) return { allow: true };
  if (killSwitchOn(root)) return { allow: false, reason: `sigil kill switch is on${killReason(root) ? `: ${killReason(root)}` : ''}. All agent actions are blocked.`, root };
  const policy = loadPolicy(root);
  const inRun = Boolean(env.SIGIL_RUN);
  const workRoot = env.SIGIL_WORKDIR || root;
  const tier = env.SIGIL_TIER || null;

  if (inRun && tier === 'read' && (WRITE_TOOLS.has(tool) || tool === 'Bash')) {
    return { allow: false, reason: `this agent has read-only access and cannot use ${tool}.`, root };
  }
  if (inRun && tier === 'write' && tool === 'Bash') {
    return { allow: false, reason: 'this agent cannot run commands.', root };
  }
  if (NETWORK_TOOLS.has(tool) && inRun && !policy.network) {
    return { allow: false, reason: 'network access is off in .sigil/policy.json (set "network": true to allow it).', root };
  }
  for (const key of PATH_KEYS) {
    const p = args[key];
    if (typeof p !== 'string' || !p) continue;
    const verdict = checkPath(policy, workRoot, p);
    if (!verdict.allowed) return { allow: false, reason: verdict.reason, root };
  }
  if (tool === 'Bash' && typeof args.command === 'string') {
    if (inRun) {
      const extra = profileCommands(loadProfile(root));
      const verdict = checkCommand(policy, args.command, extra);
      if (!verdict.allowed) return { allow: false, reason: verdict.reason, root };
    } else {
      // Interactive sessions: enforce the deny list on every chained part of
      // the command; Claude Code's own permission prompts cover the rest.
      for (const part of args.command.split(/&&|\|\||[;|\n`]|\$\(/)) {
        const words = part.trim().split(/\s+/).filter(Boolean);
        if (words.length && commandAllowed(words, policy.deny.commands)) {
          return { allow: false, reason: `command is denied by policy: ${words.join(' ')}`, root };
        }
      }
    }
  }
  return { allow: true, root };
}

/** Entry point for `sigil hook guard`: reads hook JSON from stdin. */
export async function runGuardHook() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  let input = {};
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    process.stderr.write('sigil guard: could not read hook input; blocking to be safe.\n');
    return 2;
  }
  let verdict;
  try {
    verdict = decide(input);
  } catch (err) {
    process.stderr.write(`sigil guard: ${err.message}; blocking to be safe.\n`);
    return 2;
  }
  if (verdict.allow) return 0;
  try {
    audit(verdict.root, 'hook:guard', 'tool.deny', { tool: input.tool_name, reason: verdict.reason, run: process.env.SIGIL_RUN || null, task: process.env.SIGIL_TASK || null });
  } catch {
    /* auditing must never let a blocked call through */
  }
  process.stderr.write(`Blocked by sigil policy: ${verdict.reason}\n`);
  return 2;
}
