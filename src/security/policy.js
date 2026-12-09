import { join, relative, isAbsolute, resolve } from 'node:path';
import { readJSON, writeJSON } from '../util/fs.js';
import { matchAny } from '../util/glob.js';
import { splitCommand, commandAllowed } from '../util/exec.js';
import { isInside } from '../util/paths.js';
import { sigilDir } from '../core/config.js';
import { SigilError } from '../util/errors.js';

/**
 * Policy-as-code. Lives in .sigil/policy.json, is committed with the
 * repo, and is enforced twice: by the orchestrator before work starts and
 * by the guard hook on every tool call an agent makes.
 */
export const DEFAULT_POLICY = {
  schema: 1,
  deny: {
    paths: [
      '.env',
      '.env.*',
      '**/.env',
      '**/.env.*',
      '**/*.pem',
      '**/*.key',
      '**/id_rsa*',
      '**/id_ed25519*',
      '**/.npmrc',
      '**/.pypirc',
      '**/secrets/**',
      '.git/**',
      '.sigil/**',
    ],
    commands: ['git push*', 'git remote*', 'git config*', 'npm publish*', 'rm -rf*', 'sudo*', 'curl*', 'wget*', 'ssh*', 'scp*'],
  },
  allow: {
    commands: ['git status', 'git status *', 'git diff', 'git diff *', 'git log', 'git log *', 'git show', 'git show *', 'ls', 'ls *', 'pwd'],
  },
  allowShellOperators: false,
  network: false,
  protectedBranches: ['main', 'master', 'production', 'release/*'],
  requireApproval: ['auth', 'payments', 'migrations', 'deletion', 'dependencies', 'ci', 'infra', 'secrets'],
  maxFilesChanged: 60,
  reviewers: [],
  agentTiers: {
    lead: 'read',
    planner: 'read',
    reviewer: 'read',
    builder: 'run',
    tester: 'run',
    security: 'read',
    docs: 'write',
  },
};

export const TIERS = ['read', 'write', 'run', 'network'];

export function policyPath(root) {
  return join(sigilDir(root), 'policy.json');
}

function uniq(arr) {
  return [...new Set(arr)];
}

/** Load the policy, merged over safe defaults. Deny lists are additive. */
export function loadPolicy(root) {
  const user = readJSON(policyPath(root), null);
  if (!user) return structuredClone(DEFAULT_POLICY);
  const p = structuredClone(DEFAULT_POLICY);
  if (user.deny) {
    p.deny.paths = uniq([...p.deny.paths, ...(user.deny.paths || [])]);
    p.deny.commands = uniq([...p.deny.commands, ...(user.deny.commands || [])]);
  }
  if (user.allow?.commands) p.allow.commands = uniq([...p.allow.commands, ...user.allow.commands]);
  for (const key of ['allowShellOperators', 'network', 'maxFilesChanged', 'blockOnHighRiskPatterns']) if (user[key] !== undefined) p[key] = user[key];
  for (const key of ['protectedBranches', 'requireApproval', 'reviewers']) if (Array.isArray(user[key])) p[key] = user[key];
  if (user.agentTiers && typeof user.agentTiers === 'object') {
    for (const [k, v] of Object.entries(user.agentTiers)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (!TIERS.includes(v)) throw new SigilError('POLICY_INVALID', `agentTiers.${k} must be one of ${TIERS.join(', ')}`);
      p.agentTiers[k] = v;
    }
  }
  if (Array.isArray(user.removeDefaultDeny)) {
    // Explicit, auditable opt-out for a default deny rule.
    p.deny.paths = p.deny.paths.filter((g) => !user.removeDefaultDeny.includes(g));
    p.deny.commands = p.deny.commands.filter((g) => !user.removeDefaultDeny.includes(g));
  }
  return p;
}

export function savePolicy(root, policy) {
  writeJSON(policyPath(root), policy);
}

/**
 * Check a file path an agent wants to touch.
 * @param {object} policy
 * @param {string} workRoot  The folder the agent is confined to (its worktree).
 * @param {string} filePath  Absolute or relative path from the tool call.
 * @returns {{ allowed: boolean, reason?: string }}
 */
export function checkPath(policy, workRoot, filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) return { allowed: false, reason: 'invalid path' };
  const abs = isAbsolute(filePath) ? resolve(filePath) : resolve(workRoot, filePath);
  if (!isInside(resolve(workRoot), abs)) return { allowed: false, reason: `path is outside the task folder: ${filePath}` };
  const rel = relative(resolve(workRoot), abs).split('\\').join('/');
  if (rel && matchAny(policy.deny.paths, rel)) return { allowed: false, reason: `path is protected by policy: ${rel}` };
  return { allowed: true };
}

/**
 * Check a shell command an agent wants to run.
 * @returns {{ allowed: boolean, reason?: string, argv?: string[] }}
 */
export function checkCommand(policy, command, extraAllowed = []) {
  let argv;
  try {
    argv = splitCommand(command);
  } catch (err) {
    if (!policy.allowShellOperators) return { allowed: false, reason: err.message };
    argv = String(command).trim().split(/\s+/);
  }
  const joined = argv.join(' ');
  if (commandAllowed(argv, policy.deny.commands)) return { allowed: false, reason: `command is denied by policy: ${joined}`, argv };
  if (commandAllowed(argv, [...policy.allow.commands, ...extraAllowed])) return { allowed: true, argv };
  return { allowed: false, reason: `command is not on the allowlist: ${joined}. Add it to allow.commands in .sigil/policy.json if it is safe.`, argv };
}

/** Tools available to each permission tier, using Claude Code tool names. */
export function toolsForTier(tier, policy) {
  const read = ['Read', 'Glob', 'Grep'];
  const write = [...read, 'Edit', 'Write'];
  const runTools = [...write, 'Bash'];
  let tools;
  if (tier === 'read') tools = read;
  else if (tier === 'write') tools = write;
  else if (tier === 'run') tools = runTools;
  else if (tier === 'network') tools = [...runTools, 'WebFetch', 'WebSearch'];
  else throw new SigilError('POLICY_INVALID', `Unknown tier ${tier}`);
  if (!policy.network) tools = tools.filter((t) => t !== 'WebFetch' && t !== 'WebSearch');
  return tools;
}

/** Claude Code permission rules that pre-approve the allowed commands. */
export function bashRulesFor(commands) {
  return commands.map((c) => {
    const trimmed = c.trim();
    if (trimmed.endsWith('*')) {
      const prefix = trimmed.slice(0, -1).trim();
      return `Bash(${prefix}:*)`;
    }
    return `Bash(${trimmed})`;
  });
}

/** Tier for an agent role, falling back to the safest useful tier. */
export function tierFor(policy, role) {
  return policy.agentTiers[role] || 'write';
}
