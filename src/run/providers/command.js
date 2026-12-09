import { join } from 'node:path';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { splitCommand, run, which } from '../../util/exec.js';
import { nonce } from '../../util/hash.js';
import { SigilError } from '../../util/errors.js';
import { extractJSON } from '../../plan/planner.js';

/**
 * Generic command provider, for local models and other agent CLIs.
 * The template may use {promptFile}, {model} and {cwd}. The tool's last
 * JSON line may report {"costUsd": n, "usage": {...}}.
 * Example: "aider --model ollama_chat/qwen2.5-coder --yes --message-file {promptFile}"
 */
export function commandProvider(cfg) {
  const template = cfg.providers?.command?.template;
  return {
    name: 'command',
    costReporting: false,
    available: () => {
      if (!template) return false;
      try {
        return Boolean(which(splitCommand(template)[0]));
      } catch {
        return false;
      }
    },
    async invoke(req) {
      if (!template) throw new SigilError('PROVIDER_UNCONFIGURED', 'Set providers.command.template in .sigil/config.json to use the command provider.');
      const promptFile = join(tmpdir(), `sigil-prompt-${nonce(6)}.md`);
      writeFileSync(promptFile, req.systemAppend ? `${req.systemAppend}\n\n---\n\n${req.prompt}` : req.prompt);
      try {
        const argv = splitCommand(template).map((a) =>
          a.replaceAll('{promptFile}', promptFile).replaceAll('{model}', req.model || '').replaceAll('{cwd}', req.cwd || ''),
        );
        const res = await run(argv[0], argv.slice(1), {
          cwd: req.cwd,
          env: { ...process.env, ...(req.env || {}) },
          timeoutMs: req.timeoutMs,
          signal: req.signal,
          onSpawn: req.onSpawn,
          onLine: (line) => req.onEvent?.({ kind: 'text', text: line }),
        });
        const reported = extractJSON(res.stdout.split('\n').filter((l) => l.trim().startsWith('{')).pop() || '') || {};
        return {
          ok: res.code === 0,
          text: res.stdout.slice(-20000),
          structured: null,
          costUsd: typeof reported.costUsd === 'number' ? reported.costUsd : 0,
          usage: { input: reported.usage?.input || 0, output: reported.usage?.output || 0, cacheRead: 0, cacheWrite: 0 },
          turns: null,
          exitCode: res.code,
          timedOut: res.timedOut,
          aborted: res.aborted,
          durationMs: res.durationMs,
          error: res.code === 0 ? null : res.error || res.stderr.slice(-2000) || `command exited with ${res.code}`,
          startFailed: res.code === null && !res.timedOut && !res.aborted,
        };
      } finally {
        rmSync(promptFile, { force: true });
      }
    },
  };
}
