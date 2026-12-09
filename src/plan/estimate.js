import { join } from 'node:path';
import { fileSize } from '../util/fs.js';
import { priceFor, resolveModel } from '../core/config.js';

/**
 * Cost and time estimates. These are estimates, and every report shows
 * the method: tokens are approximated from file sizes, turns from task
 * complexity, and prices from the configured pricing table. Real spend
 * is taken from provider results once the run happens.
 */
export const TURNS = { small: 8, medium: 18, large: 35 };
const OUTPUT_TOKENS_PER_TURN = 700;
const BASE_PROMPT_TOKENS = 3500;
const SECONDS_PER_TURN = 9;

/** Pick a model tier from task complexity and type. */
export function tierForTask(task) {
  if (task.tier) return task.tier;
  if (['docs', 'chore'].includes(task.type) || task.complexity === 'small') return 'small';
  if (task.complexity === 'large' || task.type === 'security') return 'large';
  return 'medium';
}

/**
 * Estimate cost and time for one task.
 * @returns {{ model: string, tier: string, inputTokens: number, outputTokens: number, low: number, expected: number, high: number, seconds: number }}
 */
export function estimateTask(root, task, cfg) {
  const tier = tierForTask(task);
  const model = resolveModel(cfg, tier);
  const price = priceFor(cfg, model);
  const fileTokens = Math.min(
    (task.files || []).reduce((sum, f) => sum + Math.ceil(fileSize(join(root, f)) / 4), 0),
    cfg.context?.maxTokens ?? 12000,
  );
  const turns = TURNS[task.complexity] || TURNS.medium;
  const contextTokens = BASE_PROMPT_TOKENS + fileTokens;
  // The first turn reads the context fresh; later turns mostly hit the prompt cache,
  // while new tool results and model output accumulate.
  const freshInput = contextTokens + turns * 900;
  const cachedInput = contextTokens * (turns - 1) + (turns * (turns - 1) * OUTPUT_TOKENS_PER_TURN) / 2;
  const outputTokens = turns * OUTPUT_TOKENS_PER_TURN;
  const cacheRead = price.cacheRead ?? price.input * 0.1;
  const expected = (freshInput * price.input + cachedInput * cacheRead + outputTokens * price.output) / 1_000_000;
  const verifyCost = cfg.verify?.reviewer ? estimateReview(cfg, task) : 0;
  const total = expected + verifyCost;
  return {
    model,
    tier,
    inputTokens: Math.round(freshInput + cachedInput),
    outputTokens,
    low: round(total * 0.5),
    expected: round(total),
    high: round(total * 2.2),
    seconds: turns * SECONDS_PER_TURN,
  };
}

function estimateReview(cfg, task) {
  const price = priceFor(cfg, resolveModel(cfg, 'medium'));
  const diffTokens = 1500 + (task.files?.length || 1) * 600;
  return ((BASE_PROMPT_TOKENS + diffTokens) * price.input + 800 * price.output) / 1_000_000;
}

function round(n) {
  return Math.round(n * 10000) / 10000;
}

/**
 * Estimate a whole plan. Time assumes waves of parallel tasks limited by
 * the configured concurrency.
 */
export function estimatePlan(root, plan, cfg, wavesList) {
  const perTask = {};
  let low = 0;
  let expected = 0;
  let high = 0;
  for (const t of plan.tasks) {
    const e = estimateTask(root, t, cfg);
    perTask[t.id] = e;
    low += e.low;
    expected += e.expected;
    high += e.high;
  }
  let seconds = 0;
  for (const wave of wavesList || [plan.tasks.map((t) => t.id)]) {
    const durations = wave.map((id) => perTask[id]?.seconds || 0).sort((a, b) => b - a);
    const slots = Math.max(1, cfg.concurrency || 1);
    let waveTime = 0;
    for (let i = 0; i < durations.length; i += slots) waveTime += durations[i];
    seconds += waveTime;
  }
  return {
    perTask,
    low: round(low),
    expected: round(expected),
    high: round(high),
    seconds,
    method: 'Estimate. Tokens are approximated from file sizes (about 4 characters per token), turns from task complexity, prices from .sigil/config.json. Actual cost comes from provider results.',
  };
}

/**
 * Budget autopilot: fit a plan into a dollar budget by stepping tasks
 * down to cheaper model tiers, then deferring the least critical tasks.
 * @returns {{ plan: object, changes: string[], fits: boolean, estimate: object }}
 */
export function fitToBudget(root, plan, cfg, budgetUsd, wavesList) {
  const changes = [];
  const next = { ...plan, tasks: plan.tasks.map((t) => ({ ...t })) };
  let est = estimatePlan(root, next, cfg, wavesList);
  if (budgetUsd === null || budgetUsd === undefined || est.expected <= budgetUsd) return { plan: next, changes, fits: true, estimate: est };
  const order = ['large', 'medium'];
  const priority = (t) => (['docs', 'chore'].includes(t.type) ? 0 : t.type === 'test' ? 1 : 2);
  for (const from of order) {
    const candidates = next.tasks.filter((t) => tierForTask(t) === from && !t.pinTier).sort((a, b) => priority(a) - priority(b));
    for (const t of candidates) {
      const to = from === 'large' ? 'medium' : 'small';
      t.tier = to;
      changes.push(`${t.id} "${t.title}": ${from} → ${to} model`);
      est = estimatePlan(root, next, cfg, wavesList);
      if (est.expected <= budgetUsd) return { plan: next, changes, fits: true, estimate: est };
    }
  }
  // Still over: defer tasks nothing else depends on, least critical first.
  const dependedOn = new Set(next.tasks.flatMap((t) => t.deps || []));
  const deferrable = next.tasks.filter((t) => !dependedOn.has(t.id)).sort((a, b) => priority(a) - priority(b));
  for (const t of deferrable) {
    if (next.tasks.length <= 1) break;
    next.tasks = next.tasks.filter((x) => x.id !== t.id);
    next.deferred = [...(next.deferred || []), t];
    changes.push(`${t.id} "${t.title}": deferred to stay within budget`);
    est = estimatePlan(root, next, cfg);
    if (est.expected <= budgetUsd) return { plan: next, changes, fits: true, estimate: est };
  }
  return { plan: next, changes, fits: est.expected <= budgetUsd, estimate: est };
}
