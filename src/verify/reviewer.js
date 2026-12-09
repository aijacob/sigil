import { wrapUntrusted } from '../security/injection.js';
import { redact } from '../security/secrets.js';
import { rolePrompt } from '../core/roster.js';
import { toolsForTier } from '../security/policy.js';
import { resolveModel } from '../core/config.js';
import { invokeWithFailover } from '../run/providers/index.js';
import { extractJSON } from '../plan/planner.js';

export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['approve', 'request_changes'] },
    score: { type: 'integer', minimum: 0, maximum: 10 },
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'nit'] },
          file: { type: 'string' },
          line: { type: 'integer' },
          issue: { type: 'string' },
          fix: { type: 'string' },
        },
        required: ['severity', 'issue'],
      },
    },
    ruleSuggestions: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'score', 'summary', 'findings'],
};

const MAX_DIFF = 60_000;

/** Prompt for the independent reviewer. It never sees the author's transcript. */
export function reviewPrompt(task, diffText, checks) {
  const diff = diffText.length > MAX_DIFF ? diffText.slice(0, MAX_DIFF) + `\n… diff truncated (${diffText.length} characters total). Read files directly if needed.` : diffText;
  const checkLines = (checks?.results || []).map((r) => `- ${r.kind} \`${r.command}\`: ${r.passed ? 'passed' : r.flaky ? 'flaky' : `failed (exit ${r.code})`}`).join('\n') || '- no checks configured';
  return `Review this change independently. You did not write it and you have not seen how it was made.

## Task
${task.title}
${task.description || ''}
${task.acceptance?.length ? `\nAcceptance criteria:\n${task.acceptance.map((a) => `- ${a}`).join('\n')}` : ''}

## Checks sigil ran
${checkLines}

## Diff
${wrapUntrusted('the diff under review', redact(diff))}

Judge whether the diff does what the task asks, correctly and safely. Read surrounding code if you need to.
Return JSON: verdict (approve or request_changes), score from 0 to 10, a short summary, findings (severity, file, line,
issue, fix) and ruleSuggestions: general project rules that would have prevented the problems you found (empty if none).
Approve only work you would merge yourself. A score of 7 or more means ready to merge.`;
}

/**
 * Run the independent reviewer on a task's diff, read-only.
 * @returns {Promise<{ review: object|null, cost: number|null, usage: object, error: string|null, provider?: string, model: string }>}
 */
export async function reviewTask({ root, cfg, policy, profile, workdir, task, diffText, checks, signal, env, hook }) {
  const model = resolveModel(cfg, cfg.verify?.reviewerTier || 'medium');
  const res = await invokeWithFailover(cfg, root, {
    label: `review ${task.id}`,
    prompt: reviewPrompt(task, diffText, checks),
    systemAppend: rolePrompt(root, 'reviewer', profile, policy),
    cwd: workdir,
    model,
    tier: 'read',
    tools: toolsForTier('read', policy),
    bashRules: [],
    jsonSchema: REVIEW_SCHEMA,
    maxBudgetUsd: Math.min(cfg.budgets?.perTaskUsd ?? 2, 1),
    timeoutMs: 10 * 60_000,
    signal,
    env,
    hook,
  });
  let review = res.structured || extractJSON(res.text);
  if (review && (typeof review.score !== 'number' || !['approve', 'request_changes'].includes(review.verdict))) review = null;
  if (review) {
    review.score = Math.max(0, Math.min(10, Math.round(review.score)));
    review.findings = Array.isArray(review.findings) ? review.findings.slice(0, 50) : [];
    review.ruleSuggestions = Array.isArray(review.ruleSuggestions) ? review.ruleSuggestions.slice(0, 5) : [];
  }
  return {
    review,
    cost: res.costUsd ?? null,
    usage: res.usage || {},
    error: review ? null : res.error || 'reviewer did not return a usable review',
    provider: res.provider,
    model,
  };
}

/** Whether a review lets the task through. */
export function reviewPasses(review, minScore = 7) {
  if (!review) return false;
  const blocking = (review.findings || []).some((f) => f.severity === 'critical' || f.severity === 'high');
  return review.verdict === 'approve' && review.score >= minScore && !blocking;
}
