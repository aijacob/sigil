import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { readJSON, writeJSON } from '../util/fs.js';
import { loadConfig, resolveModel, sigilDir } from '../core/config.js';
import { loadPolicy, toolsForTier } from '../security/policy.js';
import { loadProfile } from '../core/profile.js';
import { rolePrompt } from '../core/roster.js';
import { invokeWithFailover } from '../run/providers/index.js';
import { extractJSON } from '../plan/planner.js';
import { recordSpend } from '../core/ledger.js';
import { isValidId } from '../util/ids.js';

/**
 * Prompt regression tests. Each case in .sigil/evals/*.json sends a
 * prompt to an agent role and checks the answer with simple, explainable
 * assertions. Results are compared with a saved baseline, so a change to
 * an agent prompt or rule that breaks behaviour shows up like a failing test.
 *
 * Case file: { "cases": [ { "name": "...", "role": "reviewer", "prompt": "...",
 *   "expect": [ { "contains": "..." }, { "notContains": "..." }, { "regex": "..." },
 *   { "json": "verdict", "equals": "request_changes" } ] } ] }
 */
export function evalsDir(root) {
  return join(sigilDir(root), 'evals');
}

export function loadCases(root) {
  const dir = evalsDir(root);
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json') || f === 'baseline.json') continue;
    const data = readJSON(join(dir, f), { cases: [] });
    for (const c of data.cases || []) if (c.name && c.prompt) out.push({ ...c, file: f });
  }
  return out;
}

function getPath(obj, path) {
  return String(path).split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
}

/** Check one answer against a case's expectations. */
export function assess(answer, expect = []) {
  const failures = [];
  const text = String(answer?.text || '');
  const json = answer?.structured || extractJSON(text);
  for (const e of expect) {
    if (e.contains !== undefined && !text.toLowerCase().includes(String(e.contains).toLowerCase())) failures.push(`expected to contain "${e.contains}"`);
    if (e.notContains !== undefined && text.toLowerCase().includes(String(e.notContains).toLowerCase())) failures.push(`expected not to contain "${e.notContains}"`);
    if (e.regex !== undefined && !new RegExp(e.regex, 'i').test(text)) failures.push(`expected to match /${e.regex}/`);
    if (e.json !== undefined) {
      const v = getPath(json, e.json);
      if ('equals' in e && JSON.stringify(v) !== JSON.stringify(e.equals)) failures.push(`expected ${e.json} = ${JSON.stringify(e.equals)}, got ${JSON.stringify(v)}`);
      if ('min' in e && !(typeof v === 'number' && v >= e.min)) failures.push(`expected ${e.json} >= ${e.min}, got ${JSON.stringify(v)}`);
      if ('max' in e && !(typeof v === 'number' && v <= e.max)) failures.push(`expected ${e.json} <= ${e.max}, got ${JSON.stringify(v)}`);
    }
  }
  return { passed: failures.length === 0, failures };
}

export async function runEvals(root, { filter = null, updateBaseline = false } = {}) {
  const cfg = loadConfig(root);
  const policy = loadPolicy(root);
  const profile = loadProfile(root);
  const cases = loadCases(root).filter((c) => !filter || c.name.includes(filter));
  const results = [];
  for (const c of cases) {
    const role = isValidId(c.role || '') ? c.role : 'builder';
    const res = await invokeWithFailover(cfg, root, {
      label: `eval ${c.name}`,
      prompt: c.prompt,
      systemAppend: rolePrompt(root, role, profile, policy),
      cwd: root,
      model: resolveModel(cfg, c.tier || 'small'),
      tier: 'read',
      tools: toolsForTier('read', policy),
      bashRules: [],
      jsonSchema: c.schema || undefined,
      maxBudgetUsd: c.maxBudgetUsd ?? 0.25,
      timeoutMs: 5 * 60_000,
    });
    recordSpend(root, { runId: 'evals', purpose: 'eval', provider: res.provider, model: resolveModel(cfg, c.tier || 'small'), costUsd: res.costUsd ?? undefined, tokens: res.usage });
    const verdict = res.ok ? assess(res, c.expect) : { passed: false, failures: [res.error || 'provider error'] };
    results.push({ name: c.name, role, ...verdict, costUsd: res.costUsd ?? null });
  }
  const baselineFile = join(evalsDir(root), 'baseline.json');
  const baseline = readJSON(baselineFile, {});
  const regressions = results.filter((r) => baseline[r.name] === true && !r.passed).map((r) => r.name);
  const fixed = results.filter((r) => baseline[r.name] === false && r.passed).map((r) => r.name);
  if (updateBaseline) writeJSON(baselineFile, Object.fromEntries(results.map((r) => [r.name, r.passed])));
  return { results, regressions, fixed, passed: results.filter((r) => r.passed).length, total: results.length };
}
