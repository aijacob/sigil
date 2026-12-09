import { join } from 'node:path';
import { appendJSONL, readJSONL } from '../util/fs.js';
import { sigilDir } from './config.js';

/** Spend ledger: every provider call's real reported cost and tokens. */
export function ledgerFile(root) {
  return join(sigilDir(root), 'runs', 'spend.jsonl');
}

export function recordSpend(root, entry) {
  appendJSONL(ledgerFile(root), {
    ts: new Date().toISOString(),
    runId: entry.runId,
    taskId: entry.taskId || null,
    purpose: entry.purpose || 'task',
    provider: entry.provider || null,
    model: entry.model || null,
    type: entry.type || null,
    costUsd: typeof entry.costUsd === 'number' ? entry.costUsd : 0,
    costKnown: typeof entry.costUsd === 'number',
    tokens: entry.tokens || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    overheadTokens: entry.overheadTokens || 0,
  });
}

export function readSpend(root) {
  return readJSONL(ledgerFile(root));
}

function sameDay(a, b) {
  return a.slice(0, 10) === b.slice(0, 10);
}

export function spentToday(root) {
  const today = new Date().toISOString();
  return readSpend(root).filter((e) => sameDay(e.ts, today)).reduce((s, e) => s + e.costUsd, 0);
}

export function spentTotal(root) {
  return readSpend(root).reduce((s, e) => s + e.costUsd, 0);
}

export function spentOnRun(root, runId) {
  return readSpend(root).filter((e) => e.runId === runId).reduce((s, e) => s + e.costUsd, 0);
}

/**
 * Spend report grouped by month, run and task type.
 * @param {string} root
 * @param {{ since?: string }} [opts]
 */
export function spendReport(root, { since } = {}) {
  const entries = readSpend(root).filter((e) => !since || e.ts >= since);
  const by = (keyFn) => {
    const m = {};
    for (const e of entries) {
      const k = keyFn(e) || 'unknown';
      const r = (m[k] ||= { costUsd: 0, calls: 0, input: 0, output: 0, overheadTokens: 0, unknownCost: 0 });
      r.costUsd += e.costUsd;
      r.calls++;
      r.input += (e.tokens?.input || 0) + (e.tokens?.cacheRead || 0) + (e.tokens?.cacheWrite || 0);
      r.output += e.tokens?.output || 0;
      r.overheadTokens += e.overheadTokens || 0;
      if (!e.costKnown) r.unknownCost++;
    }
    return m;
  };
  return {
    total: entries.reduce((s, e) => s + e.costUsd, 0),
    calls: entries.length,
    byMonth: by((e) => e.ts.slice(0, 7)),
    byRun: by((e) => e.runId),
    byType: by((e) => e.type),
    byPurpose: by((e) => e.purpose),
    byModel: by((e) => e.model),
  };
}
