import { join } from 'node:path';
import { readJSONL, writeJSONL } from '../util/fs.js';
import { withLock } from '../util/lock.js';
import { newId, assertId } from '../util/ids.js';
import { sha256 } from '../util/hash.js';
import { redactSecrets } from '../security/secrets.js';
import { detectInjection, stripInvisible } from '../security/injection.js';
import { estimateTokens } from '../util/tokens.js';
import { SigilError } from '../util/errors.js';
import { sigilDir } from '../core/config.js';
import { bm25, similarity, normalizeText } from './search.js';

export const SOURCES = ['user', 'agent', 'review', 'import'];
export const KINDS = ['fact', 'lesson', 'preference', 'convention'];

export function memoryFile(root, scope = 'local') {
  if (scope === 'team') return join(sigilDir(root), 'team', 'memory.jsonl');
  if (scope === 'local') return join(sigilDir(root), 'memory', 'local.jsonl');
  throw new SigilError('MEMORY_SCOPE', `Unknown memory scope ${scope}`);
}

function isExpired(e, now = Date.now()) {
  return e.expiresAt && Date.parse(e.expiresAt) < now;
}

/** All live (unexpired) entries across scopes. */
export function allMemory(root, { includeExpired = false } = {}) {
  const out = [];
  for (const scope of ['team', 'local']) {
    for (const e of readJSONL(memoryFile(root, scope))) {
      if (includeExpired || !isExpired(e)) out.push({ ...e, scope });
    }
  }
  return out;
}

/**
 * Add a memory entry. Secrets are redacted, invisible characters are
 * stripped, exact and near duplicates are merged, and the store is
 * capped so it never grows without bound.
 * @returns {{ entry: object, action: 'added'|'duplicate'|'merged' }}
 */
export function addMemory(root, input, cfg) {
  const scope = input.scope || cfg?.memory?.scope || 'local';
  const source = SOURCES.includes(input.source) ? input.source : 'user';
  const kind = KINDS.includes(input.kind) ? input.kind : 'fact';
  let text = stripInvisible(String(input.text || '')).trim();
  if (!text) throw new SigilError('MEMORY_EMPTY', 'Memory text is empty.');
  if (text.length > 2000) text = text.slice(0, 2000);
  const red = redactSecrets(text);
  text = red.text;
  const injection = detectInjection(text);
  const ttlDays = input.ttlDays ?? cfg?.memory?.defaultTtlDays ?? 180;
  const file = memoryFile(root, scope);
  return withLock(file + '.lock', () => {
    const entries = readJSONL(file);
    const norm = normalizeText(text);
    const hash = sha256(norm);
    const exact = entries.find((e) => e.hash === hash);
    if (exact) return { entry: exact, action: 'duplicate' };
    const near = entries.find((e) => similarity(e.text, text) >= 0.85);
    const now = new Date();
    const entry = {
      id: near?.id || newId('mem'),
      text,
      kind,
      source,
      provenance: input.provenance || null,
      tags: Array.isArray(input.tags) ? input.tags.map(String).slice(0, 10) : [],
      createdAt: near?.createdAt || now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: ttlDays ? new Date(now.getTime() + ttlDays * 86400000).toISOString() : null,
      hash,
      redacted: red.count,
      injectionRisk: injection.risk,
    };
    let next = near ? entries.map((e) => (e.id === near.id ? entry : e)) : [...entries, entry];
    next = next.filter((e) => !isExpired(e));
    const max = cfg?.memory?.maxEntries ?? 500;
    if (next.length > max) {
      // Drop the oldest agent-written entries first; people's own notes go last.
      const rank = (e) => (e.source === 'user' ? 1 : 0);
      next = next.sort((a, b) => rank(a) - rank(b) || Date.parse(a.updatedAt) - Date.parse(b.updatedAt)).slice(next.length - max);
    }
    writeJSONL(file, next);
    return { entry, action: near ? 'merged' : 'added' };
  });
}

export function searchMemory(root, query, { limit = 8, maxTokens = Infinity } = {}) {
  const entries = allMemory(root);
  const ranked = bm25(entries, (e) => `${e.text} ${(e.tags || []).join(' ')}`, query);
  const out = [];
  let used = 0;
  for (const { doc, score } of ranked) {
    const t = estimateTokens(doc.text);
    if (used + t > maxTokens) break;
    used += t;
    out.push({ ...doc, score: Math.round(score * 100) / 100 });
    if (out.length >= limit) break;
  }
  return out;
}

function findScoped(root, id) {
  assertId(id, 'memory id');
  for (const scope of ['local', 'team']) {
    const file = memoryFile(root, scope);
    const entries = readJSONL(file);
    const idx = entries.findIndex((e) => e.id === id);
    if (idx >= 0) return { file, entries, idx };
  }
  throw new SigilError('NOT_FOUND', `No memory entry ${id}`);
}

export function updateMemory(root, id, text) {
  const { file, entries, idx } = findScoped(root, id);
  const red = redactSecrets(stripInvisible(String(text)).trim());
  entries[idx] = { ...entries[idx], text: red.text, hash: sha256(normalizeText(red.text)), updatedAt: new Date().toISOString(), redacted: red.count, source: 'user' };
  writeJSONL(file, entries);
  return entries[idx];
}

export function deleteMemory(root, id) {
  const { file, entries, idx } = findScoped(root, id);
  const [removed] = entries.splice(idx, 1);
  writeJSONL(file, entries);
  return removed;
}

/** Remove expired entries and report what was pruned. */
export function pruneMemory(root) {
  let pruned = 0;
  for (const scope of ['local', 'team']) {
    const file = memoryFile(root, scope);
    const entries = readJSONL(file);
    const live = entries.filter((e) => !isExpired(e));
    pruned += entries.length - live.length;
    if (live.length !== entries.length) writeJSONL(file, live);
  }
  return pruned;
}
