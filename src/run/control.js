import { join } from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { readJSONL, appendJSONL, writeAtomic, readText } from '../util/fs.js';
import { sigilDir } from '../core/config.js';
import { runDir } from '../core/state.js';
import { audit } from '../security/audit.js';

/**
 * Run control: pause, stop, steer and the global kill switch. Controls
 * are files, so the CLI, the web console and a phone can all drive a run
 * that another process is executing.
 */
export function killFile(root) {
  return join(sigilDir(root), 'KILL');
}

export function killSwitchOn(root) {
  return existsSync(killFile(root));
}

export function setKillSwitch(root, on, reason = '') {
  if (on) {
    writeAtomic(killFile(root), JSON.stringify({ at: new Date().toISOString(), reason }) + '\n');
    audit(root, 'user', 'kill-switch.on', { reason });
  } else {
    rmSync(killFile(root), { force: true });
    audit(root, 'user', 'kill-switch.off', {});
  }
}

export function killReason(root) {
  try {
    return JSON.parse(readText(killFile(root), '{}')).reason || '';
  } catch {
    return '';
  }
}

function controlFile(root, runId) {
  return join(runDir(root, runId), 'control.jsonl');
}

/** Send a control command to a run: pause, stop, resume or steer. */
export function sendControl(root, runId, action, data = {}) {
  const cmd = { ts: new Date().toISOString(), action, ...data };
  appendJSONL(controlFile(root, runId), cmd);
  audit(root, data.by || 'user', `run.${action}`, { runId, ...data });
  return cmd;
}

/** Commands not yet handled, read from position `cursor`. */
export function readControls(root, runId, cursor = 0) {
  const all = readJSONL(controlFile(root, runId));
  return { commands: all.slice(cursor), cursor: all.length };
}
