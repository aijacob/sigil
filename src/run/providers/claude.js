import { run, which } from '../../util/exec.js';

/**
 * Claude Code provider. Runs `claude -p` headless in the task folder,
 * with the tool set, permissions, budget cap and guard hook sigil sets.
 */
export function buildClaudeArgs(req) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (req.model) args.push('--model', req.model);
  if (req.fallbackModels?.length) args.push('--fallback-model', req.fallbackModels.join(','));
  args.push('--permission-mode', req.permissionMode || 'dontAsk');
  args.push('--tools', (req.tools && req.tools.length ? req.tools : ['Read', 'Glob', 'Grep']).join(','));
  const settings = {
    permissions: { allow: [...(req.tools || []).filter((t) => t !== 'Bash'), ...(req.bashRules || [])] },
  };
  if (req.hook) {
    // Exec form (command + args): no shell is involved, so paths with spaces
    // work the same in bash, Git Bash and PowerShell.
    settings.hooks = { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: req.hook.command, args: req.hook.args, timeout: 30 }] }] };
  }
  args.push('--settings', JSON.stringify(settings));
  if (req.systemAppend) args.push('--append-system-prompt', req.systemAppend);
  if (req.maxBudgetUsd && req.maxBudgetUsd > 0) args.push('--max-budget-usd', String(Math.max(0.01, Math.round(req.maxBudgetUsd * 100) / 100)));
  if (req.jsonSchema) args.push('--json-schema', JSON.stringify(req.jsonSchema));
  return [...args, ...(req.extraArgs || [])];
}

/** Parse one line of Claude Code stream-json output into a sigil event. */
export function parseClaudeLine(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return null;
  }
  if (msg.type === 'assistant' && msg.message?.content) {
    const events = [];
    for (const part of msg.message.content) {
      if (part.type === 'tool_use') events.push({ kind: 'tool', name: part.name, input: part.input || {}, id: part.id });
      else if (part.type === 'text' && part.text) events.push({ kind: 'text', text: part.text });
    }
    return { kind: 'turn', events };
  }
  if (msg.type === 'user' && msg.message?.content) {
    const results = msg.message.content.filter((p) => p.type === 'tool_result').map((p) => ({ kind: 'tool_result', id: p.tool_use_id, isError: Boolean(p.is_error) }));
    return results.length ? { kind: 'results', events: results } : null;
  }
  if (msg.type === 'result') return { kind: 'result', raw: msg };
  if (msg.type === 'system' && msg.subtype === 'init') return { kind: 'init', sessionId: msg.session_id, model: msg.model };
  return null;
}

/** Normalise Claude's final result message. */
export function claudeResult(raw) {
  const u = raw?.usage || {};
  return {
    ok: raw ? !raw.is_error && raw.subtype === 'success' : false,
    text: typeof raw?.result === 'string' ? raw.result : '',
    structured: raw?.structured_output ?? null,
    costUsd: typeof raw?.total_cost_usd === 'number' ? raw.total_cost_usd : null,
    usage: {
      input: u.input_tokens || 0,
      output: u.output_tokens || 0,
      cacheRead: u.cache_read_input_tokens || 0,
      cacheWrite: u.cache_creation_input_tokens || 0,
    },
    turns: raw?.num_turns ?? null,
    sessionId: raw?.session_id ?? null,
    stopReason: raw?.subtype ?? null,
    budgetExceeded: raw?.subtype === 'error_max_budget_usd',
  };
}

export function claudeProvider(cfg) {
  const command = cfg.providers?.claude?.command || 'claude';
  return {
    name: 'claude',
    costReporting: true,
    available: () => Boolean(which(command)),
    /**
     * @param {object} req
     * @returns {Promise<object>}
     */
    async invoke(req) {
      const args = buildClaudeArgs({ ...req, extraArgs: [...(cfg.providers?.claude?.extraArgs || []), ...(req.extraArgs || [])] });
      let final = null;
      let sessionId = null;
      let turns = 0;
      const res = await run(command, args, {
        cwd: req.cwd,
        env: { ...process.env, ...(req.env || {}) },
        input: req.prompt,
        timeoutMs: req.timeoutMs,
        signal: req.signal,
        onSpawn: req.onSpawn,
        onLine: (line) => {
          const ev = parseClaudeLine(line);
          if (!ev) return;
          if (ev.kind === 'init') sessionId = ev.sessionId;
          if (ev.kind === 'turn') {
            turns++;
            for (const e of ev.events) req.onEvent?.(e);
          }
          if (ev.kind === 'results') for (const e of ev.events) req.onEvent?.(e);
          if (ev.kind === 'result') final = ev.raw;
        },
      });
      const out = claudeResult(final);
      return {
        ...out,
        sessionId: out.sessionId || sessionId,
        turns: out.turns ?? turns,
        exitCode: res.code,
        timedOut: res.timedOut,
        aborted: res.aborted,
        durationMs: res.durationMs,
        error: final ? (out.ok ? null : `Claude stopped: ${out.stopReason}`) : res.error || (res.stderr || '').trim().slice(-2000) || `claude exited with code ${res.code} and no result`,
        startFailed: !final && (res.error !== undefined || res.code === null),
      };
    },
  };
}
