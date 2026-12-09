import { join } from 'node:path';
import { appendJSONL, readJSONL } from '../util/fs.js';
import { sigilDir } from '../core/config.js';

/**
 * Outcome learning. Every finished task records which role and model
 * handled which task type, whether it passed verification and review,
 * and what it cost. The router uses these numbers, and shows them.
 */
export function outcomesFile(root) {
  return join(sigilDir(root), 'outcomes.jsonl');
}

export function recordOutcome(root, o) {
  appendJSONL(outcomesFile(root), {
    ts: new Date().toISOString(),
    runId: o.runId,
    taskId: o.taskId,
    type: o.type,
    role: o.role,
    model: o.model,
    tier: o.tier,
    provider: o.provider,
    success: Boolean(o.success),
    reviewScore: o.reviewScore ?? null,
    costUsd: o.costUsd ?? null,
    durationMs: o.durationMs ?? null,
  });
}

export function readOutcomes(root) {
  return readJSONL(outcomesFile(root));
}

/**
 * Success statistics per task type and tier, with a Beta(1,1) prior so
 * a tier with little history is neither trusted nor ruled out.
 */
export function stats(root) {
  const table = {};
  for (const o of readOutcomes(root)) {
    const key = `${o.type}|${o.tier}`;
    const s = (table[key] ||= { type: o.type, tier: o.tier, runs: 0, successes: 0, cost: 0, costRuns: 0 });
    s.runs++;
    if (o.success) s.successes++;
    if (typeof o.costUsd === 'number') {
      s.cost += o.costUsd;
      s.costRuns++;
    }
  }
  return Object.values(table).map((s) => ({
    ...s,
    successRate: (s.successes + 1) / (s.runs + 2),
    avgCost: s.costRuns ? s.cost / s.costRuns : null,
  }));
}

const ORDER = ['small', 'medium', 'large'];

/**
 * Choose a tier for a task type from history. Picks the cheapest tier
 * whose expected success rate is within `tolerance` of the best tier,
 * once it has at least `minRuns` of evidence. Returns the reason, so the
 * choice is never a black box.
 * @returns {{ tier: string|null, reason: string }}
 */
export function routeTier(root, type, { minRuns = 3, tolerance = 0.05 } = {}) {
  const rows = stats(root).filter((s) => s.type === type && s.runs >= minRuns);
  if (!rows.length) return { tier: null, reason: `not enough history for ${type} tasks yet (needs ${minRuns} runs per tier)` };
  const best = Math.max(...rows.map((r) => r.successRate));
  const viable = rows.filter((r) => r.successRate >= best - tolerance).sort((a, b) => ORDER.indexOf(a.tier) - ORDER.indexOf(b.tier));
  const pick = viable[0];
  return {
    tier: pick.tier,
    reason: `${type} tasks on ${pick.tier} models succeed ${(pick.successRate * 100).toFixed(0)}% of the time over ${pick.runs} runs (best tier: ${(best * 100).toFixed(0)}%)`,
  };
}
