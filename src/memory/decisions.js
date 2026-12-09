import { join } from 'node:path';
import { appendJSONL, readJSONL } from '../util/fs.js';
import { newId } from '../util/ids.js';
import { redact } from '../security/secrets.js';
import { sigilDir } from '../core/config.js';
import { bm25 } from './search.js';

/** Decision log: what was decided, why, and by whom. Searchable. */
export function decisionsFile(root) {
  return join(sigilDir(root), 'decisions.jsonl');
}

export function logDecision(root, { decision, why, by = 'user', runId = null, taskId = null, alternatives = [] }) {
  const entry = {
    id: newId('dec'),
    ts: new Date().toISOString(),
    decision: redact(String(decision).slice(0, 1000)),
    why: redact(String(why || '').slice(0, 2000)),
    alternatives: alternatives.map((a) => redact(String(a).slice(0, 300))).slice(0, 8),
    by,
    runId,
    taskId,
  };
  appendJSONL(decisionsFile(root), entry);
  return entry;
}

export function listDecisions(root) {
  return readJSONL(decisionsFile(root));
}

export function searchDecisions(root, query, limit = 10) {
  return bm25(listDecisions(root), (d) => `${d.decision} ${d.why} ${(d.alternatives || []).join(' ')}`, query)
    .slice(0, limit)
    .map((r) => r.doc);
}
