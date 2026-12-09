import { join } from 'node:path';
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { sha256, canonicalJSON } from '../util/hash.js';
import { ensureDir } from '../util/fs.js';
import { withLock } from '../util/lock.js';
import { redactDeep } from './secrets.js';
import { sigilDir } from '../core/config.js';

const GENESIS = '0'.repeat(64);

export function auditPath(root) {
  return join(sigilDir(root), 'audit.jsonl');
}

function lastLine(file) {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n').filter((l) => l.trim());
  return lines.length ? lines[lines.length - 1] : null;
}

function entryHash(prevHash, body) {
  return sha256(prevHash + canonicalJSON(body));
}

/**
 * Append a tamper-evident audit record. Each record carries the hash of
 * the previous one, so editing or deleting any past record breaks the
 * chain and `verifyAudit` reports exactly where.
 * @param {string} root
 * @param {string} actor   e.g. "user", "sigil", "agent:builder", "hook:guard"
 * @param {string} action  e.g. "run.start", "tool.deny", "merge"
 * @param {Record<string, unknown>} [data]
 */
export function audit(root, actor, action, data = {}) {
  const file = auditPath(root);
  ensureDir(sigilDir(root));
  return withLock(file + '.lock', () => {
    const prevLine = lastLine(file);
    let prevHash = GENESIS;
    let seq = 0;
    if (prevLine) {
      try {
        const prev = JSON.parse(prevLine);
        prevHash = prev.hash;
        seq = prev.seq + 1;
      } catch {
        // A torn last line is preserved as evidence; the chain records the break.
        prevHash = sha256(prevLine);
        seq = -1;
      }
    }
    if (seq < 0) {
      const all = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
      seq = all.length;
    }
    const body = { seq, ts: new Date().toISOString(), actor, action, data: redactDeep(data) };
    const record = { ...body, prevHash, hash: entryHash(prevHash, body) };
    appendFileSync(file, JSON.stringify(record) + '\n');
    return record;
  });
}

/** Current head hash of the audit chain (pinned into receipts). */
export function auditHead(root) {
  const line = lastLine(auditPath(root));
  if (!line) return GENESIS;
  try {
    return JSON.parse(line).hash;
  } catch {
    return sha256(line);
  }
}

/**
 * Verify the whole chain.
 * @returns {{ ok: boolean, count: number, head: string, brokenAt?: number, reason?: string }}
 */
export function verifyAudit(root) {
  const file = auditPath(root);
  if (!existsSync(file)) return { ok: true, count: 0, head: GENESIS };
  const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
  let prevHash = GENESIS;
  for (let i = 0; i < lines.length; i++) {
    let rec;
    try {
      rec = JSON.parse(lines[i]);
    } catch {
      return { ok: false, count: lines.length, head: prevHash, brokenAt: i, reason: `line ${i + 1} is not valid JSON` };
    }
    const { prevHash: p, hash, ...body } = rec;
    if (p !== prevHash) return { ok: false, count: lines.length, head: prevHash, brokenAt: i, reason: `record ${i} does not link to the previous record` };
    if (rec.seq !== i) return { ok: false, count: lines.length, head: prevHash, brokenAt: i, reason: `record ${i} has sequence ${rec.seq}` };
    if (entryHash(p, body) !== hash) return { ok: false, count: lines.length, head: prevHash, brokenAt: i, reason: `record ${i} was modified after it was written` };
    prevHash = hash;
  }
  return { ok: true, count: lines.length, head: prevHash };
}

/** Read all audit records. */
export function readAudit(root) {
  const file = auditPath(root);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** Export the audit log for compliance evidence, as JSON or CSV. */
export function exportAudit(root, format = 'json') {
  const records = readAudit(root);
  const verification = verifyAudit(root);
  if (format === 'csv') {
    const esc = (v) => {
      const s = typeof v === 'string' ? v : JSON.stringify(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const header = 'seq,timestamp,actor,action,data,hash,prev_hash';
    const rows = records.map((r) => [r.seq, r.ts, r.actor, r.action, r.data, r.hash, r.prevHash].map(esc).join(','));
    return [header, ...rows].join('\n') + '\n';
  }
  return JSON.stringify({ exportedAt: new Date().toISOString(), verification, records }, null, 2) + '\n';
}
