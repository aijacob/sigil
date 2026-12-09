import { join } from 'node:path';
import { readdirSync, existsSync } from 'node:fs';
import { readJSON, writeJSON, appendJSONL, readJSONL, ensureDir } from '../util/fs.js';
import { withLock } from '../util/lock.js';
import { assertId } from '../util/ids.js';
import { SigilError } from '../util/errors.js';
import { sigilDir } from './config.js';
import { redactDeep } from '../security/secrets.js';

export function runsDir(root) {
  return join(sigilDir(root), 'runs');
}

export function runDir(root, runId) {
  return join(runsDir(root), assertId(runId, 'run id'));
}

export function runFile(root, runId) {
  return join(runDir(root, runId), 'run.json');
}

export function loadRun(root, runId) {
  const run = readJSON(runFile(root, runId), null);
  if (!run) throw new SigilError('NOT_FOUND', `No run ${runId}. See \`sigil runs\`.`);
  return run;
}

export function saveRun(root, run) {
  run.updatedAt = new Date().toISOString();
  writeJSON(runFile(root, run.id), run);
  return run;
}

/** Read-modify-write a run under a lock, so the engine, CLI and console never clobber each other. */
export function updateRun(root, runId, fn) {
  return withLock(runFile(root, runId) + '.lock', () => {
    const run = loadRun(root, runId);
    const out = fn(run) || run;
    return saveRun(root, out);
  });
}

export function listRuns(root) {
  const dir = runsDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => readJSON(join(dir, d.name, 'run.json'), null))
    .filter(Boolean)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** The most recent run, used when a command is given no run id. */
export function latestRunId(root) {
  return listRuns(root)[0]?.id || null;
}

export function eventsFile(root, runId) {
  return join(runDir(root, runId), 'events.jsonl');
}

/**
 * Append a run event. Events are the time-travel log: replay reads them,
 * and fork restarts from any checkpoint they recorded.
 */
export function logEvent(root, runId, type, data = {}) {
  const file = eventsFile(root, runId);
  ensureDir(runDir(root, runId));
  return withLock(file + '.lock', () => {
    const seq = readJSONL(file).length;
    const ev = { seq, ts: new Date().toISOString(), type, ...redactDeep(data) };
    appendJSONL(file, ev);
    return ev;
  });
}

export function readEvents(root, runId) {
  return readJSONL(eventsFile(root, runId));
}

/** A one-line title for a run, without list markers. */
export function briefTitle(brief) {
  const line = String(brief || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return line.replace(/^(?:[-*]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').slice(0, 160);
}

export const TERMINAL_TASK = new Set(['done', 'failed', 'skipped', 'stuck', 'conflict', 'cancelled']);
export const TERMINAL_RUN = new Set(['done', 'failed', 'partial', 'stopped', 'cancelled']);
