import { readFileSync, writeFileSync, appendFileSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { confine } from '../../util/paths.js';
import { SigilError } from '../../util/errors.js';

/**
 * Scripted provider: replays file edits from a JSON script instead of
 * calling a model. It exists for sigil's own tests, demos and
 * reproducible benchmarks of the harness itself. It is never used as a
 * fallback, and runs made with it are labelled "scripted" in receipts.
 *
 * Script format:
 * { "rules": [ { "match": "regex", "actions": [ { "write": "path", "content": "..." },
 *   { "replace": "path", "find": "a", "with": "b" }, { "append": "path", "content": "..." },
 *   { "delete": "path" } ], "summary": "...", "structured": {...}, "costUsd": 0.01,
 *   "fail": false, "loop": false, "delayMs": 0 } ] }
 */
export function scriptedProvider(cfg, root) {
  const loadScript = () => {
    const file = process.env.SIGIL_SCRIPT || cfg.providers?.scripted?.file;
    if (!file) throw new SigilError('PROVIDER_UNCONFIGURED', 'Set SIGIL_SCRIPT or providers.scripted.file to use the scripted provider.');
    const full = isAbsolute(file) ? file : join(root || process.cwd(), file);
    return JSON.parse(readFileSync(full, 'utf8'));
  };
  return {
    name: 'scripted',
    costReporting: true,
    available: () => {
      try {
        loadScript();
        return true;
      } catch {
        return false;
      }
    },
    async invoke(req) {
      const started = Date.now();
      const script = loadScript();
      const haystack = `${req.prompt}\n${req.label || ''}`;
      const rule = (script.rules || []).find((r) => new RegExp(r.match, 'i').test(haystack));
      if (!rule) {
        return { ok: true, text: 'No scripted rule matched; made no changes.', structured: script.defaultStructured ?? null, costUsd: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, turns: 1, exitCode: 0, durationMs: 0, error: null };
      }
      if (rule.delayMs) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, rule.delayMs);
          req.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            resolve();
          }, { once: true });
        });
      }
      if (req.signal?.aborted) {
        return { ok: false, text: '', structured: null, costUsd: rule.costUsd || 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, turns: 1, exitCode: null, aborted: true, durationMs: Date.now() - started, error: 'aborted' };
      }
      if (rule.loop) {
        for (let i = 0; i < 20 && !req.signal?.aborted; i++) {
          req.onEvent?.({ kind: 'tool', name: 'Read', input: { file_path: 'same.js' } });
          await new Promise((r) => setTimeout(r, 5));
        }
        return { ok: false, text: 'looped', structured: null, costUsd: rule.costUsd || 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, turns: 20, exitCode: null, aborted: Boolean(req.signal?.aborted), durationMs: Date.now() - started, error: 'aborted' };
      }
      for (const a of rule.actions || []) {
        const target = a.write || a.append || a.replace || a.delete;
        const full = confine(req.cwd, target);
        req.onEvent?.({ kind: 'tool', name: a.delete ? 'Bash' : 'Edit', input: { file_path: full } });
        if (a.write !== undefined) {
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, a.content ?? '');
        } else if (a.append !== undefined) {
          mkdirSync(dirname(full), { recursive: true });
          appendFileSync(full, a.content ?? '');
        } else if (a.replace !== undefined) {
          let text = '';
          try {
            text = readFileSync(full, 'utf8');
          } catch (err) {
            if (err.code !== 'ENOENT') throw err;
          }
          writeFileSync(full, text.replace(a.find, a.with));
        } else if (a.delete !== undefined) {
          rmSync(full, { force: true });
        }
      }
      const summary = rule.summary || 'Applied scripted changes.';
      req.onEvent?.({ kind: 'text', text: summary });
      return {
        ok: !rule.fail,
        text: summary,
        structured: rule.structured ?? null,
        costUsd: rule.costUsd ?? 0,
        usage: { input: rule.inputTokens || 0, output: rule.outputTokens || 0, cacheRead: 0, cacheWrite: 0 },
        turns: 1,
        exitCode: rule.fail ? 1 : 0,
        durationMs: Date.now() - started,
        error: rule.fail ? rule.error || 'scripted failure' : null,
      };
    },
  };
}
