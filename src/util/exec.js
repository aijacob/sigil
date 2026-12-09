import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, delimiter, extname } from 'node:path';
import { SigilError } from './errors.js';

const IS_WIN = process.platform === 'win32';
const SHELL_META = new Set([';', '&', '|', '`', '$', '<', '>', '(', ')', '\n', '\r']);
const SAFE_WIN_ARG = /^[A-Za-z0-9_@%+=:,./\\-]*$/;

/**
 * Split a command string into argv without ever invoking a shell.
 * Single and double quotes group words. Shell operators (; & | ` $ < > ( ))
 * outside quotes are rejected, so a command string can never chain,
 * redirect or substitute.
 * @param {string} str
 * @returns {string[]}
 */
export function splitCommand(str) {
  if (typeof str !== 'string' || !str.trim()) throw new SigilError('CMD_EMPTY', 'Command is empty.');
  const out = [];
  let cur = '';
  let has = false;
  let quote = null;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\' && (str[i + 1] === '"' || str[i + 1] === '\\')) cur += str[++i];
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
      continue;
    }
    if (SHELL_META.has(ch)) {
      throw new SigilError('CMD_UNSAFE', `Shell operator "${ch === '\n' ? '\\n' : ch}" is not allowed in commands. Sigil runs commands without a shell.`, { command: str });
    }
    cur += ch;
  }
  if (quote) throw new SigilError('CMD_UNSAFE', 'Unclosed quote in command.', { command: str });
  if (has || cur) out.push(cur);
  if (!out.length) throw new SigilError('CMD_EMPTY', 'Command is empty.');
  return out;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Check argv against allowlist patterns like "npm test" or "npm run *".
 * `*` matches any run of characters. Matching is on the space-joined argv.
 */
export function commandAllowed(argv, patterns) {
  const joined = argv.join(' ');
  return (patterns || []).some((p) => {
    const t = p.trim();
    const re = new RegExp('^' + t.split('*').map(escapeRe).join('.*') + '$');
    if (re.test(joined)) return true;
    // Like Claude Code rules, a trailing " *" also matches the bare command.
    return t.endsWith(' *') && joined === t.slice(0, -2);
  });
}

/** Find an executable on PATH, honouring PATHEXT on Windows. */
export function which(cmd, env = process.env) {
  const pathVar = env.PATH || env.Path || '';
  const exts = IS_WIN ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const hasDir = /[\\/]/.test(cmd);
  const dirs = hasDir ? [''] : pathVar.split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const base = hasDir ? cmd : join(dir, cmd);
    if (IS_WIN && extname(base)) {
      if (existsSync(base)) return base;
    }
    for (const ext of exts) {
      const full = base + ext;
      if (existsSync(full)) return full;
    }
  }
  return null;
}

function prepare(cmd, args, env) {
  if (!IS_WIN) return { file: cmd, args, shell: false };
  const resolved = which(cmd, env) || cmd;
  const ext = extname(resolved).toLowerCase();
  if (ext === '.cmd' || ext === '.bat') {
    // Windows can only start .cmd and .bat files through cmd.exe. To keep
    // that safe, every argument must be plain (no spaces or metacharacters).
    for (const a of args) {
      if (!SAFE_WIN_ARG.test(a)) {
        throw new SigilError('CMD_UNSAFE', `Argument "${a}" cannot be passed safely to ${resolved}. Use plain arguments without spaces or special characters.`);
      }
    }
    return { file: `"${resolved}"`, args, shell: true };
  }
  return { file: resolved, args, shell: false };
}

/** Kill a process and all its children. */
export function killTree(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    if (IS_WIN) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-child.pid, signal);
    }
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

/**
 * Run a program without a shell and collect its output.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{
 *   cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, input?: string,
 *   onStdout?: (chunk: string) => void, onStderr?: (chunk: string) => void,
 *   onLine?: (line: string) => void, signal?: AbortSignal, maxBytes?: number,
 *   onSpawn?: (child: import('node:child_process').ChildProcess) => void
 * }} [opts]
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string, timedOut: boolean, aborted: boolean, durationMs: number, error?: string }>}
 */
export function run(cmd, args = [], opts = {}) {
  const env = opts.env || process.env;
  const maxBytes = opts.maxBytes ?? 4 * 1024 * 1024;
  const started = Date.now();
  return new Promise((resolvePromise) => {
    let prepared;
    try {
      prepared = prepare(cmd, args, env);
    } catch (err) {
      resolvePromise({ code: null, stdout: '', stderr: '', timedOut: false, aborted: false, durationMs: 0, error: err.message });
      return;
    }
    let child;
    try {
      child = spawn(prepared.file, prepared.args, {
        cwd: opts.cwd,
        env,
        shell: prepared.shell,
        detached: !IS_WIN,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolvePromise({ code: null, stdout: '', stderr: '', timedOut: false, aborted: false, durationMs: 0, error: err.message });
      return;
    }
    opts.onSpawn?.(child);
    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const cap = (acc, chunk) => {
      const next = acc + chunk;
      return next.length > maxBytes ? next.slice(next.length - maxBytes) : next;
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      stdout = cap(stdout, d);
      opts.onStdout?.(d);
      if (opts.onLine) {
        lineBuf += d;
        let idx;
        while ((idx = lineBuf.indexOf('\n')) >= 0) {
          const line = lineBuf.slice(0, idx);
          lineBuf = lineBuf.slice(idx + 1);
          if (line.trim()) opts.onLine(line);
        }
      }
    });
    child.stderr.on('data', (d) => {
      stderr = cap(stderr, d);
      opts.onStderr?.(d);
    });
    let timer = null;
    let hardTimer = null;
    const stop = () => {
      killTree(child, 'SIGTERM');
      hardTimer = setTimeout(() => killTree(child, 'SIGKILL'), 3000);
      hardTimer.unref?.();
    };
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, opts.timeoutMs);
    }
    const onAbort = () => {
      aborted = true;
      stop();
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hardTimer) clearTimeout(hardTimer);
      opts.signal?.removeEventListener?.('abort', onAbort);
      if (opts.onLine && lineBuf.trim()) opts.onLine(lineBuf);
      resolvePromise({ code, stdout, stderr, timedOut, aborted, durationMs: Date.now() - started, ...(error ? { error } : {}) });
    };
    child.on('error', (err) => finish(null, err.message));
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {});
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

/** Run a command string (split safely, never through a shell). */
export function runCommand(command, opts = {}) {
  const argv = splitCommand(command);
  return run(argv[0], argv.slice(1), opts);
}

/** Synchronous git or tool call that throws on failure. Used for short local commands. */
export function runSync(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env || process.env, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (res.error) throw new SigilError('EXEC_FAILED', `${cmd} failed to start: ${res.error.message}`);
  if (res.status !== 0 && !opts.allowFail) {
    throw new SigilError('EXEC_FAILED', `${cmd} ${args.join(' ')} exited with ${res.status}: ${(res.stderr || res.stdout || '').trim().slice(0, 2000)}`, { status: res.status });
  }
  return { code: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}
