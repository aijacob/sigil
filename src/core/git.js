import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, rmSync, symlinkSync } from 'node:fs';
import { runSync } from '../util/exec.js';
import { sha256 } from '../util/hash.js';
import { SigilError } from '../util/errors.js';
import { ensureDir } from '../util/fs.js';

const SAFE_GIT = ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];

/** Dependency folders sigil links into worktrees; never committed. */
export const LINKED_DIRS = ['node_modules', '.venv', 'venv'];
const EXCLUDE_LINKED = LINKED_DIRS.map((d) => `:(exclude)${d}`);

/**
 * Link dependency folders from the main checkout into a worktree, so
 * tests run without reinstalling. Only folders git does not track are linked.
 */
export function linkDependencies(root, workdir) {
  const linked = [];
  for (const d of LINKED_DIRS) {
    const src = join(root, d);
    const dest = join(workdir, d);
    if (existsSync(src) && !existsSync(dest)) {
      const tracked = g(root, ['ls-files', '--error-unmatch', d], { allowFail: true }).code === 0;
      if (tracked) continue;
      try {
        symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir');
        linked.push(d);
      } catch {
        /* linking is a speed-up, not a requirement */
      }
    }
  }
  return linked;
}

function g(cwd, args, opts = {}) {
  return runSync('git', args, { cwd, ...opts });
}

export function gitAvailable() {
  try {
    g(process.cwd(), ['--version']);
    return true;
  } catch {
    return false;
  }
}

/** Top-level folder of the git repo containing `cwd`, or null. */
export function repoRoot(cwd) {
  const r = g(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

export function revParse(cwd, ref) {
  const r = g(cwd, ['rev-parse', '--verify', `${ref}^{commit}`], { allowFail: true });
  if (r.code !== 0) throw new SigilError('BAD_REF', `Unknown git ref: ${ref}`);
  return r.stdout.trim();
}

export function headSha(cwd) {
  return g(cwd, ['rev-parse', 'HEAD']).stdout.trim();
}

export function currentBranch(cwd) {
  const r = g(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

export function hasCommits(cwd) {
  return g(cwd, ['rev-parse', '--verify', 'HEAD'], { allowFail: true }).code === 0;
}

/** Uncommitted changes, ignoring sigil's own folder. */
export function dirtyFiles(cwd) {
  const out = g(cwd, ['status', '--porcelain', '--untracked-files=all']).stdout;
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).trim())
    .filter((p) => !p.startsWith('.sigil/'));
}

function identityArgs(cwd) {
  const name = g(cwd, ['config', 'user.name'], { allowFail: true }).stdout.trim();
  const email = g(cwd, ['config', 'user.email'], { allowFail: true }).stdout.trim();
  const args = [];
  if (!name) args.push('-c', 'user.name=sigil');
  if (!email) args.push('-c', 'user.email=sigil@localhost');
  return args;
}

/**
 * Folder for task worktrees. Kept outside the repo, so test runners and
 * linters in the main project never pick up agents' in-progress copies.
 */
export function worktreeBase(root) {
  const base = process.env.SIGIL_HOME
    ? process.env.SIGIL_HOME
    : process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'sigil')
      : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'sigil');
  return join(base, 'worktrees', `${basename(root).replace(/[^A-Za-z0-9._-]/g, '_')}-${sha256(root).slice(0, 10)}`);
}

export function branchExists(cwd, branch) {
  return g(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true }).code === 0;
}

/** Create an isolated worktree on a new branch starting at `base`. */
export function addWorktree(root, path, branch, base) {
  ensureDir(join(path, '..'));
  if (existsSync(path)) throw new SigilError('WORKTREE_EXISTS', `Worktree folder already exists: ${path}`);
  if (branchExists(root, branch)) g(root, ['worktree', 'add', path, branch]);
  else g(root, ['worktree', 'add', '-b', branch, path, base]);
  return path;
}

export function removeWorktree(root, path) {
  if (!existsSync(path)) {
    g(root, ['worktree', 'prune'], { allowFail: true });
    return;
  }
  g(root, ['worktree', 'remove', '--force', path], { allowFail: true });
  g(root, ['worktree', 'prune'], { allowFail: true });
}

export function deleteBranch(root, branch) {
  return g(root, ['branch', '-D', branch], { allowFail: true }).code === 0;
}

export function listBranches(root, pattern) {
  return g(root, ['branch', '--list', pattern, '--format=%(refname:short)']).stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

/**
 * Commit everything in the folder as a checkpoint. Git hooks and signing
 * are skipped for checkpoints so they are fast and never prompt.
 * @returns {string|null} New commit sha, or null when nothing changed.
 */
export function commitAll(cwd, message) {
  g(cwd, ['add', '-A', '--', '.', ...EXCLUDE_LINKED]);
  const staged = g(cwd, ['diff', '--cached', '--name-only']).stdout.trim();
  if (!staged) return null;
  g(cwd, [...SAFE_GIT, ...identityArgs(cwd), 'commit', '-q', '--no-verify', '-m', message]);
  return headSha(cwd);
}

/**
 * Snapshot the working folder without touching the agent's index or
 * branch: files are staged into a temporary index, written as a tree and
 * stored as a commit under refs/sigil/checkpoints/... Each snapshot is a
 * point you can fork or roll back to later.
 * @returns {string|null} Snapshot commit sha, or null when unchanged.
 */
export function snapshot(cwd, ref, message) {
  const gitDir = g(cwd, ['rev-parse', '--git-dir']).stdout.trim();
  const indexFile = join(isAbsoluteLike(gitDir) ? gitDir : join(cwd, gitDir), `sigil-snapshot-${process.pid}-${Date.now()}.index`);
  const env = { ...process.env, GIT_INDEX_FILE: indexFile };
  try {
    g(cwd, ['read-tree', 'HEAD'], { env });
    g(cwd, ['add', '-A', '--', '.', ...EXCLUDE_LINKED], { env });
    const tree = g(cwd, ['write-tree'], { env }).stdout.trim();
    const parentRef = g(cwd, ['rev-parse', '--verify', '--quiet', ref], { allowFail: true });
    const parent = parentRef.code === 0 ? parentRef.stdout.trim() : headSha(cwd);
    const parentTree = g(cwd, ['rev-parse', `${parent}^{tree}`]).stdout.trim();
    if (parentTree === tree) return null;
    const commit = g(cwd, [...identityArgs(cwd), 'commit-tree', tree, '-p', parent, '-m', message]).stdout.trim();
    g(cwd, ['update-ref', ref, commit]);
    return commit;
  } finally {
    try {
      rmSync(indexFile, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function isAbsoluteLike(p) {
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
}

export function changedFiles(cwd, base, head = 'HEAD') {
  return g(cwd, ['diff', '--name-only', `${base}..${head}`]).stdout.split('\n').filter(Boolean);
}

export function diff(cwd, base, head = 'HEAD') {
  return g(cwd, ['diff', '--no-color', `${base}..${head}`]).stdout;
}

/** Per-file additions and deletions between two commits. */
export function numstat(cwd, base, head = 'HEAD') {
  return g(cwd, ['diff', '--numstat', `${base}..${head}`]).stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [a, d, ...rest] = line.split('\t');
      return { file: rest.join('\t'), additions: a === '-' ? 0 : Number(a), deletions: d === '-' ? 0 : Number(d), binary: a === '-' };
    });
}

/**
 * Merge a branch into the current branch of `cwd`.
 * @returns {{ ok: boolean, conflicts: string[] }}
 */
export function mergeBranch(cwd, branch, message) {
  const r = g(cwd, [...SAFE_GIT, ...identityArgs(cwd), 'merge', '--no-ff', '--no-verify', '-m', message, branch], { allowFail: true });
  if (r.code === 0) return { ok: true, conflicts: [] };
  const conflicts = g(cwd, ['diff', '--name-only', '--diff-filter=U'], { allowFail: true }).stdout.split('\n').filter(Boolean);
  return { ok: false, conflicts, output: (r.stdout + r.stderr).slice(0, 4000) };
}

/** Revert a merge commit with a new commit (never rewrites history). */
export function revertMerge(cwd, sha) {
  const parents = g(cwd, ['rev-list', '--parents', '-n', '1', sha]).stdout.trim().split(/\s+/).length - 1;
  const args = [...SAFE_GIT, ...identityArgs(cwd), 'revert', '--no-edit'];
  if (parents > 1) args.push('-m', '1');
  args.push(sha);
  const r = g(cwd, args, { allowFail: true });
  if (r.code !== 0) {
    g(cwd, ['revert', '--abort'], { allowFail: true });
    return { ok: false, output: (r.stdout + r.stderr).trim().slice(0, 2000) };
  }
  return { ok: true };
}

export function abortMerge(cwd) {
  g(cwd, ['merge', '--abort'], { allowFail: true });
}

/** Finish a merge whose conflicts were resolved in the working tree. */
export function concludeMerge(cwd, message) {
  g(cwd, ['add', '-A']);
  g(cwd, [...SAFE_GIT, ...identityArgs(cwd), 'commit', '-q', '--no-verify', '-m', message]);
  return headSha(cwd);
}

export function resetHard(cwd, sha) {
  g(cwd, ['reset', '-q', '--hard', sha]);
  g(cwd, ['clean', '-q', '-fd']);
}

export function checkout(cwd, ref) {
  g(cwd, ['checkout', '-q', ref]);
}

export function updateBranchRef(root, branch, sha) {
  g(root, ['update-ref', `refs/heads/${branch}`, sha]);
}

export function fileAtRef(cwd, ref, path) {
  const r = g(cwd, ['show', `${ref}:${path}`], { allowFail: true });
  return r.code === 0 ? r.stdout : null;
}

/** Top authors of a path from git history (for the architecture map). */
export function topAuthors(cwd, path, limit = 3) {
  const r = g(cwd, ['log', '--format=%an', '-n', '300', '--', path], { allowFail: true });
  if (r.code !== 0) return [];
  const counts = new Map();
  for (const n of r.stdout.split('\n').filter(Boolean)) counts.set(n, (counts.get(n) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([name, commits]) => ({ name, commits }));
}

export function remoteUrl(cwd) {
  const r = g(cwd, ['remote', 'get-url', 'origin'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}
