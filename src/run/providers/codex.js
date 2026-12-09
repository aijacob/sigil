import { run, which } from '../../util/exec.js';

/**
 * OpenAI Codex CLI provider (`codex exec`). Codex does not run Claude
 * Code hooks, so sigil relies on Codex's own sandbox while the task runs
 * and re-checks the resulting diff against policy afterwards.
 */
export function buildCodexArgs(req) {
  const sandbox = req.tier === 'read' ? 'read-only' : 'workspace-write';
  const args = ['exec', '--json', '--sandbox', sandbox, '--skip-git-repo-check'];
  if (req.cwd) args.push('--cd', req.cwd);
  if (req.model && !['haiku', 'sonnet', 'opus', 'fable'].includes(req.model)) args.push('--model', req.model);
  return [...args, ...(req.extraArgs || []), '-'];
}

export function parseCodexLine(line) {
  try {
    const msg = JSON.parse(line);
    if (msg.type === 'item.completed' && msg.item) {
      const it = msg.item;
      if (it.type === 'command_execution') return { kind: 'tool', name: 'Bash', input: { command: it.command } };
      if (it.type === 'file_change') return { kind: 'tool', name: 'Edit', input: { changes: it.changes } };
      if (it.type === 'agent_message') return { kind: 'text', text: it.text || '' };
    }
    if (msg.type === 'turn.completed') return { kind: 'usage', usage: msg.usage || {} };
    if (msg.type === 'turn.failed' || msg.type === 'error') return { kind: 'error', message: msg.error?.message || msg.message || 'codex error' };
  } catch {
    /* not JSON */
  }
  return null;
}

export function codexProvider(cfg) {
  const command = cfg.providers?.codex?.command || 'codex';
  return {
    name: 'codex',
    costReporting: false,
    available: () => Boolean(which(command)),
    async invoke(req) {
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      let lastText = '';
      let error = null;
      let turns = 0;
      const prompt = req.systemAppend ? `${req.systemAppend}\n\n---\n\n${req.prompt}` : req.prompt;
      const res = await run(command, buildCodexArgs({ ...req, extraArgs: cfg.providers?.codex?.extraArgs }), {
        cwd: req.cwd,
        env: { ...process.env, ...(req.env || {}) },
        input: prompt,
        timeoutMs: req.timeoutMs,
        signal: req.signal,
        onSpawn: req.onSpawn,
        onLine: (line) => {
          const ev = parseCodexLine(line);
          if (!ev) return;
          if (ev.kind === 'usage') {
            turns++;
            usage.input += ev.usage.input_tokens || 0;
            usage.cacheRead += ev.usage.cached_input_tokens || 0;
            usage.output += ev.usage.output_tokens || 0;
          } else if (ev.kind === 'text') {
            lastText = ev.text;
            req.onEvent?.(ev);
          } else if (ev.kind === 'error') {
            error = ev.message;
          } else {
            req.onEvent?.(ev);
          }
        },
      });
      const ok = res.code === 0 && !error;
      return {
        ok,
        text: lastText,
        structured: null,
        costUsd: null,
        usage,
        turns,
        exitCode: res.code,
        timedOut: res.timedOut,
        aborted: res.aborted,
        durationMs: res.durationMs,
        error: ok ? null : error || res.error || (res.stderr || '').trim().slice(-2000) || `codex exited with code ${res.code}`,
        startFailed: res.code === null && !res.timedOut && !res.aborted,
      };
    },
  };
}
