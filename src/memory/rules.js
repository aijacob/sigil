import { join } from 'node:path';
import { readJSONL, writeJSONL, appendJSONL, readText, writeAtomic } from '../util/fs.js';
import { newId, assertId } from '../util/ids.js';
import { redact } from '../security/secrets.js';
import { stripInvisible } from '../security/injection.js';
import { SigilError } from '../util/errors.js';
import { sigilDir } from '../core/config.js';
import { similarity } from './search.js';

/**
 * Project rules. Review rejections become proposed rules; only rules a
 * person approves are added to approved.md and given to every agent.
 */
export function proposedFile(root) {
  return join(sigilDir(root), 'rules', 'proposed.jsonl');
}

export function approvedFile(root) {
  return join(sigilDir(root), 'rules', 'approved.md');
}

export function proposeRule(root, text, source = {}) {
  const clean = redact(stripInvisible(String(text)).trim()).slice(0, 400);
  if (!clean) return null;
  const existing = readJSONL(proposedFile(root));
  const approved = approvedRules(root);
  if ([...existing.map((r) => r.text), ...approved].some((t) => similarity(t, clean) >= 0.8)) return null;
  const rule = { id: newId('rule'), text: clean, source, proposedAt: new Date().toISOString() };
  appendJSONL(proposedFile(root), rule);
  return rule;
}

export function listProposed(root) {
  return readJSONL(proposedFile(root));
}

export function approvedRules(root) {
  const text = readText(approvedFile(root), '');
  return text
    .split('\n')
    .filter((l) => /^\s*-\s+/.test(l))
    .map((l) => l.replace(/^\s*-\s+/, '').trim());
}

export function approveRule(root, id) {
  assertId(id, 'rule id');
  const rules = listProposed(root);
  const rule = rules.find((r) => r.id === id);
  if (!rule) throw new SigilError('NOT_FOUND', `No proposed rule ${id}`);
  const current = readText(approvedFile(root), '# Project rules\n\n');
  writeAtomic(approvedFile(root), current.replace(/\s*$/, '\n') + `- ${rule.text}\n`);
  writeJSONL(proposedFile(root), rules.filter((r) => r.id !== id));
  return rule;
}

export function rejectRule(root, id) {
  assertId(id, 'rule id');
  const rules = listProposed(root);
  if (!rules.some((r) => r.id === id)) throw new SigilError('NOT_FOUND', `No proposed rule ${id}`);
  writeJSONL(proposedFile(root), rules.filter((r) => r.id !== id));
}

export function addApprovedRule(root, text) {
  const clean = redact(stripInvisible(String(text)).trim()).slice(0, 400);
  const current = readText(approvedFile(root), '# Project rules\n\n');
  writeAtomic(approvedFile(root), current.replace(/\s*$/, '\n') + `- ${clean}\n`);
  return clean;
}
