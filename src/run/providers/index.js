import { claudeProvider } from './claude.js';
import { codexProvider } from './codex.js';
import { commandProvider } from './command.js';
import { scriptedProvider } from './scripted.js';
import { SigilError } from '../../util/errors.js';

const FACTORIES = { claude: claudeProvider, codex: codexProvider, command: commandProvider, scripted: scriptedProvider };

export function getProvider(cfg, name, root) {
  const f = FACTORIES[name];
  if (!f) throw new SigilError('PROVIDER_UNKNOWN', `Unknown provider ${name}`);
  if (cfg.offline && (name === 'claude' || name === 'codex')) {
    throw new SigilError('OFFLINE', `Offline mode is on, so the ${name} provider (which calls a cloud API) is disabled.`);
  }
  return f(cfg, root);
}

/**
 * Invoke the primary provider, failing over to the next configured
 * provider only when a provider could not run at all (missing CLI,
 * crashed on start, or service unavailable). A task that ran and failed
 * is not retried elsewhere, so failover never hides a real failure.
 */
export async function invokeWithFailover(cfg, root, req, onFailover) {
  const chain = [cfg.provider, ...(cfg.fallbackProviders || [])].filter((v, i, a) => a.indexOf(v) === i);
  let last = null;
  for (const name of chain) {
    let provider;
    try {
      provider = getProvider(cfg, name, root);
    } catch (err) {
      last = { ok: false, error: err.message, startFailed: true, provider: name };
      continue;
    }
    if (!provider.available()) {
      last = { ok: false, error: `${name} is not available on this machine`, startFailed: true, provider: name };
      onFailover?.(name, last.error);
      continue;
    }
    const res = await provider.invoke(req);
    res.provider = name;
    const unavailable = res.startFailed || /overloaded|503|529|rate.?limit|ECONNRESET|ENOTFOUND/i.test(res.error || '');
    if (res.ok || !unavailable || res.aborted || res.timedOut) return res;
    last = res;
    onFailover?.(name, res.error);
  }
  return last || { ok: false, error: 'No provider available', startFailed: true };
}
