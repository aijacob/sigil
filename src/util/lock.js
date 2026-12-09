import { mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { SigilError } from './errors.js';

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
function sleepMs(ms) {
  Atomics.wait(sleepBuf, 0, 0, ms);
}

/**
 * Cross-process lock using an atomic mkdir. Locks older than `staleMs`
 * are treated as abandoned (a crashed process) and broken.
 * @template T
 * @param {string} lockPath
 * @param {() => T} fn
 * @returns {T}
 */
export function withLock(lockPath, fn, { timeoutMs = 10000, staleMs = 15000 } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      mkdirSync(lockPath);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > staleMs) {
          rmSync(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - start > timeoutMs) throw new SigilError('LOCK_TIMEOUT', `Timed out waiting for lock ${lockPath}`);
      sleepMs(20 + Math.floor(Math.random() * 30));
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lockPath, { recursive: true, force: true });
  }
}
