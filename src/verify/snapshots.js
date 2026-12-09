import { join } from 'node:path';
import { appendJSONL, readJSONL } from '../util/fs.js';
import { sigilDir } from '../core/config.js';

/** Regression snapshots: per-run quality metrics, compared run to run. */
export function snapshotsFile(root) {
  return join(sigilDir(root), 'snapshots.jsonl');
}

export function metricsFromChecks(checks) {
  const m = { checks: {}, tests: null };
  for (const r of checks?.results || []) {
    m.checks[`${r.kind}:${r.command}`] = r.passed ? 'pass' : r.flaky ? 'flaky' : 'fail';
    if (r.kind === 'test' && r.counts) {
      m.tests = m.tests || { passed: 0, failed: 0, skipped: 0 };
      m.tests.passed += r.counts.passed;
      m.tests.failed += r.counts.failed;
      m.tests.skipped += r.counts.skipped || 0;
    }
  }
  return m;
}

export function recordSnapshot(root, snap) {
  appendJSONL(snapshotsFile(root), { ts: new Date().toISOString(), ...snap });
}

export function lastSnapshot(root, exceptRunId) {
  const all = readJSONL(snapshotsFile(root)).filter((s) => s.runId !== exceptRunId);
  return all[all.length - 1] || null;
}

/**
 * Compare a run's metrics with the previous run's.
 * @returns {string[]} Plain-English regressions; empty when none.
 */
export function compareSnapshots(prev, cur) {
  if (!prev || !cur) return [];
  const out = [];
  for (const [key, state] of Object.entries(cur.metrics?.checks || {})) {
    const before = prev.metrics?.checks?.[key];
    if (before === 'pass' && state !== 'pass') out.push(`${key.replace(':', ' `')}\` passed last run and is now ${state === 'flaky' ? 'flaky' : 'failing'}`);
  }
  const pt = prev.metrics?.tests;
  const ct = cur.metrics?.tests;
  if (pt && ct) {
    if (ct.passed < pt.passed) out.push(`passing tests went down from ${pt.passed} to ${ct.passed}`);
    if (ct.failed > pt.failed) out.push(`failing tests went up from ${pt.failed} to ${ct.failed}`);
  }
  if (typeof prev.avgReviewScore === 'number' && typeof cur.avgReviewScore === 'number' && cur.avgReviewScore < prev.avgReviewScore - 2) {
    out.push(`average review score dropped from ${prev.avgReviewScore.toFixed(1)} to ${cur.avgReviewScore.toFixed(1)}`);
  }
  return out;
}
