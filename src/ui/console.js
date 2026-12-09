import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { chmodSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { readJSON, writeJSON, readText } from '../util/fs.js';
import { sigilDir, loadConfig } from '../core/config.js';
import { listRuns, loadRun, readEvents, updateRun } from '../core/state.js';
import { approve as approveRun } from '../run/engine.js';
import { sendControl, killSwitchOn, setKillSwitch, killReason } from '../run/control.js';
import { spentToday, spentTotal } from '../core/ledger.js';
import { listProposed, approveRule, rejectRule } from '../memory/rules.js';
import { allMemory, searchMemory } from '../memory/store.js';
import { receiptPaths } from '../verify/receipts.js';
import { ghostRun } from '../plan/ghost.js';
import { assertId } from '../util/ids.js';
import { audit } from '../security/audit.js';
import { BIN_PATH, VERSION } from '../version.js';
import { consolePage } from './page.js';

const MAX_BODY = 64 * 1024;

function safeEqual(a, b) {
  const A = Buffer.from(String(a || ''));
  const B = Buffer.from(String(b || ''));
  return A.length === B.length && timingSafeEqual(A, B);
}

function cookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** Whether the engine process for a run is alive. */
export function engineAlive(run) {
  if (!run.pid || !run.heartbeat) return false;
  if (Date.now() - Date.parse(run.heartbeat) > 20_000) return false;
  try {
    process.kill(run.pid, 0);
    return true;
  } catch {
    return false;
  }
}

function summary(run) {
  const states = Object.values(run.tasks);
  return {
    id: run.id,
    brief: run.brief.split('\n')[0].slice(0, 160),
    status: run.status,
    approved: run.approved,
    createdAt: run.createdAt,
    tasks: run.plan.tasks.length,
    done: states.filter((s) => s.status === 'done').length,
    needsApproval: states.filter((s) => s.status === 'needs_approval').length + (run.approved ? 0 : 1),
    stuck: states.filter((s) => s.status === 'stuck').length,
    costUsd: run.totals?.costUsd ?? 0,
    budgetUsd: run.budget?.perRunUsd ?? null,
    alive: engineAlive(run),
  };
}

function startEngine(root, runId) {
  const child = spawn(process.execPath, [BIN_PATH, 'run', runId, '--quiet', '--wait-approvals'], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

/**
 * Local web console. Binds to 127.0.0.1 by default. Every request needs
 * the session token (set as an HttpOnly, SameSite=Strict cookie from the
 * one-time URL); writes also need a matching X-Sigil-Token header and a
 * same-origin request. The Host header is checked to stop DNS rebinding.
 * No CORS headers are ever sent.
 */
export function startConsole(root, { port = 7456, host = '127.0.0.1' } = {}) {
  const token = randomBytes(24).toString('hex');
  const allowAnyHost = host === '0.0.0.0' || host === '::';
  const server = createServer(async (req, res) => {
    const send = (code, body, type = 'application/json; charset=utf-8', extra = {}) => {
      res.writeHead(code, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY',
        ...extra,
      });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      const actualPort = server.address().port;
      const hostHeader = String(req.headers.host || '');
      const okHosts = [`127.0.0.1:${actualPort}`, `localhost:${actualPort}`, `[::1]:${actualPort}`, `${host}:${actualPort}`];
      if (!allowAnyHost && !okHosts.includes(hostHeader)) return send(421, { error: 'unexpected Host header' });
      const url = new URL(req.url, `http://${hostHeader || 'localhost'}`);
      const qToken = url.searchParams.get('token');
      if (url.pathname === '/' && qToken) {
        if (!safeEqual(qToken, token)) return send(401, 'Invalid token. Use the link printed by `sigil console`.', 'text/plain; charset=utf-8');
        return send(302, '', 'text/plain', { location: '/', 'set-cookie': `sigil_token=${token}; HttpOnly; SameSite=Strict; Path=/` });
      }
      const authed = safeEqual(cookie(req, 'sigil_token'), token);
      if (!authed) return send(401, url.pathname === '/' ? 'Open the link printed by `sigil console` to sign in.' : { error: 'unauthorised' }, url.pathname === '/' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8');

      if (req.method === 'GET' && url.pathname === '/') {
        const nonce = randomBytes(16).toString('base64');
        return send(200, consolePage({ token, nonce, version: VERSION }), 'text/html; charset=utf-8', {
          'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        });
      }

      if (req.method === 'POST') {
        const origin = req.headers.origin;
        if (origin && origin !== `http://${hostHeader}`) return send(403, { error: 'cross-origin request refused' });
        if (!safeEqual(req.headers['x-sigil-token'], token)) return send(403, { error: 'missing or wrong X-Sigil-Token' });
      }

      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] !== 'api') return send(404, { error: 'not found' });

      if (req.method === 'GET') {
        if (parts[1] === 'overview') {
          const cfg = loadConfig(root);
          const runs = listRuns(root);
          return send(200, {
            version: VERSION,
            killSwitch: killSwitchOn(root),
            killReason: killReason(root),
            spentToday: spentToday(root),
            spentTotal: spentTotal(root),
            budgets: cfg.budgets,
            runs: runs.slice(0, 50).map(summary),
            proposedRules: listProposed(root),
            memoryCount: allMemory(root).length,
          });
        }
        if (parts[1] === 'runs' && parts[2] && !parts[3]) {
          const run = loadRun(root, assertId(parts[2], 'run id'));
          let ghost = null;
          try {
            ghost = ghostRun(root, run, loadConfig(root));
          } catch {
            ghost = null;
          }
          return send(200, { run, alive: engineAlive(run), events: readEvents(root, run.id).slice(-300), ghost });
        }
        if (parts[1] === 'runs' && parts[3] === 'receipts' && parts[4]) {
          const p = receiptPaths(root, assertId(parts[2], 'run id'), assertId(parts[4], 'receipt name'));
          const html = readText(p.html, null);
          if (!html) return send(404, { error: 'no such receipt' });
          return send(200, html, 'text/html; charset=utf-8', { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'", 'x-frame-options': 'SAMEORIGIN' });
        }
        if (parts[1] === 'memory') {
          const q = url.searchParams.get('q');
          return send(200, q ? searchMemory(root, q, { limit: 50 }) : allMemory(root).slice(-100).reverse());
        }
        return send(404, { error: 'not found' });
      }

      if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > MAX_BODY) return send(413, { error: 'request too large' });
        }
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          return send(400, { error: 'invalid JSON' });
        }
        const by = 'user (console)';
        if (parts[1] === 'kill') {
          setKillSwitch(root, Boolean(body.on), String(body.reason || 'set from the console').slice(0, 200));
          return send(200, { killSwitch: killSwitchOn(root) });
        }
        if (parts[1] === 'rules' && parts[2] && ['approve', 'reject'].includes(parts[3])) {
          const id = assertId(parts[2], 'rule id');
          if (parts[3] === 'approve') approveRule(root, id);
          else rejectRule(root, id);
          audit(root, by, `rule.${parts[3]}`, { id });
          return send(200, { ok: true });
        }
        if (parts[1] === 'runs' && parts[2] && parts[3]) {
          const runId = assertId(parts[2], 'run id');
          const run = loadRun(root, runId);
          const alive = engineAlive(run);
          const action = parts[3];
          const taskIds = Array.isArray(body.taskIds) ? body.taskIds.map((t) => assertId(t, 'task id')) : null;
          const taskId = body.taskId ? assertId(body.taskId, 'task id') : null;
          if (action === 'approve') {
            if (alive) sendControl(root, runId, 'approve', { taskIds, by });
            else approveRun(root, runId, { taskIds, by });
            return send(200, { ok: true });
          }
          if (action === 'reject') {
            if (alive) sendControl(root, runId, 'reject', { taskIds, by });
            else updateRun(root, runId, (r) => {
              for (const id of taskIds || []) if (r.tasks[id]?.status === 'needs_approval') Object.assign(r.tasks[id], { status: 'skipped', note: 'rejected by a person' });
            });
            audit(root, by, 'run.reject', { runId, taskIds });
            return send(200, { ok: true });
          }
          if (['stop', 'pause'].includes(action)) {
            sendControl(root, runId, action, { by });
            return send(200, { ok: true, applied: alive ? 'sent to the running engine' : 'recorded; the run is not running' });
          }
          if (action === 'steer' && taskId) {
            const guidance = String(body.guidance || '').slice(0, 2000);
            if (!guidance.trim()) return send(400, { error: 'guidance is empty' });
            if (alive) sendControl(root, runId, 'steer', { taskId, guidance, by });
            else {
              updateRun(root, runId, (r) => {
                const st = r.tasks[taskId];
                if (!st) return;
                st.guidance = [...(st.guidance || []), guidance];
                if (['stuck', 'failed'].includes(st.status)) Object.assign(st, { status: 'pending', note: 'restarted with guidance' });
              });
              audit(root, by, 'run.steer', { runId, taskId });
            }
            return send(200, { ok: true });
          }
          if (action === 'skip' && taskId) {
            if (alive) sendControl(root, runId, 'skip', { taskId, by });
            else updateRun(root, runId, (r) => {
              if (r.tasks[taskId]) Object.assign(r.tasks[taskId], { status: 'skipped', note: 'skipped by a person' });
            });
            return send(200, { ok: true });
          }
          if (action === 'resume') {
            const fresh = loadRun(root, runId);
            if (!fresh.approved) return send(409, { error: 'approve the run first' });
            if (engineAlive(fresh)) return send(200, { ok: true, applied: 'already running' });
            if (killSwitchOn(root)) return send(409, { error: 'the kill switch is on' });
            startEngine(root, runId);
            audit(root, by, 'run.resume', { runId });
            return send(200, { ok: true, applied: 'started' });
          }
        }
        return send(404, { error: 'not found' });
      }
      return send(405, { error: 'method not allowed' });
    } catch (err) {
      return send(err.code === 'NOT_FOUND' ? 404 : err.code === 'INVALID_ID' ? 400 : 500, { error: err.message });
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const actual = server.address().port;
      const shownHost = host === '0.0.0.0' || host === '::' ? 'YOUR-LAN-IP' : host;
      const url = `http://${shownHost}:${actual}/?token=${token}`;
      const file = join(sigilDir(root), 'console.json');
      writeJSON(file, { url, pid: process.pid, startedAt: new Date().toISOString() });
      try {
        chmodSync(file, 0o600);
      } catch {
        /* best effort on Windows */
      }
      resolve({ server, url, token, port: actual, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

export function consoleInfo(root) {
  return readJSON(join(sigilDir(root), 'console.json'), null);
}
