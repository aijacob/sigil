import { runCommand } from '../util/exec.js';
import { redact } from '../security/secrets.js';

const KINDS = ['test', 'lint', 'typecheck'];

/**
 * Parse test counts from common runners' output: node:test, Jest, Vitest,
 * Mocha, pytest, Go and Cargo. Returns null when nothing recognisable is found.
 * @param {string} out
 * @returns {{ passed: number, failed: number, skipped: number }|null}
 */
export function parseTestCounts(out) {
  const text = String(out || '');
  let m;
  if ((m = text.match(/^# pass (\d+)[\s\S]*?^# fail (\d+)/m))) {
    const skipped = Number(text.match(/^# skipped (\d+)/m)?.[1] || 0);
    return { passed: Number(m[1]), failed: Number(m[2]), skipped };
  }
  if ((m = text.match(/Tests:\s+(.*)/))) {
    const s = m[1];
    const n = (re) => Number(s.match(re)?.[1] || 0);
    return { passed: n(/(\d+) passed/), failed: n(/(\d+) failed/), skipped: n(/(\d+) skipped/) };
  }
  if ((m = text.match(/(\d+) passing/))) {
    return { passed: Number(m[1]), failed: Number(text.match(/(\d+) failing/)?.[1] || 0), skipped: Number(text.match(/(\d+) pending/)?.[1] || 0) };
  }
  if ((m = text.match(/=+ (.*?) in [\d.]+s/))) {
    const s = m[1];
    const n = (re) => Number(s.match(re)?.[1] || 0);
    if (/passed|failed|error/.test(s)) return { passed: n(/(\d+) passed/), failed: n(/(\d+) failed/) + n(/(\d+) errors?/), skipped: n(/(\d+) skipped/) };
  }
  if ((m = text.match(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/))) {
    return { passed: Number(m[1]), failed: Number(m[2]), skipped: Number(m[3]) };
  }
  const goOk = (text.match(/^ok\s+\S+/gm) || []).length;
  const goFail = (text.match(/^(?:FAIL|--- FAIL)\s+\S+/gm) || []).length;
  if (goOk || goFail) return { passed: goOk, failed: goFail, skipped: 0 };
  return null;
}

function tail(s, n = 4000) {
  const t = redact(String(s || ''));
  return t.length > n ? '…' + t.slice(t.length - n) : t;
}

/**
 * Run the project's verification commands in a folder. Failing tests are
 * re-run up to `flakyReruns` times: a test that fails and then passes is
 * reported as flaky rather than as a pass or a failure.
 * @returns {Promise<{ results: object[], passed: boolean, ran: number }>}
 */
export async function runChecks(workdir, profile, cfg, { kinds = KINDS, timeoutMs = 15 * 60_000, onProgress } = {}) {
  const results = [];
  const env = { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' };
  // Never let a parent test runner's context leak into the project's own tests.
  delete env.NODE_TEST_CONTEXT;
  for (const kind of kinds) {
    for (const command of profile?.commands?.[kind] || []) {
      onProgress?.(`${kind}: ${command}`);
      const attempts = [];
      let res = await safeRun(command, workdir, env, timeoutMs);
      attempts.push(res.code);
      let flaky = false;
      if (res.code !== 0 && kind === 'test' && !res.error) {
        for (let i = 0; i < (cfg.verify?.flakyReruns ?? 2); i++) {
          const again = await safeRun(command, workdir, env, timeoutMs);
          attempts.push(again.code);
          if (again.code === 0) {
            flaky = true;
            res = again;
            break;
          }
        }
      }
      results.push({
        kind,
        command,
        code: res.code,
        passed: res.code === 0 && !flaky,
        flaky,
        timedOut: res.timedOut,
        error: res.error || null,
        attempts,
        durationMs: res.durationMs,
        counts: kind === 'test' ? parseTestCounts(res.stdout + '\n' + res.stderr) : null,
        output: tail(res.stdout + (res.stderr ? '\n' + res.stderr : '')),
      });
    }
  }
  return { results, passed: results.every((r) => r.passed), ran: results.length };
}

async function safeRun(command, cwd, env, timeoutMs) {
  try {
    return await runCommand(command, { cwd, env, timeoutMs });
  } catch (err) {
    return { code: null, stdout: '', stderr: '', timedOut: false, durationMs: 0, error: err.message };
  }
}

/** Short text describing check failures, fed back to the agent on retry. */
export function failureFeedback(checks) {
  return checks.results
    .filter((r) => !r.passed)
    .map((r) => `${r.kind} \`${r.command}\` ${r.flaky ? 'is flaky' : `failed (exit ${r.code})`}\n${r.output.slice(-2500)}`)
    .join('\n\n');
}
