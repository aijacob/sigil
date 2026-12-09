import { join } from 'node:path';
import { readJSON, writeJSON } from '../util/fs.js';
import { SigilError } from '../util/errors.js';

export const SIGIL_DIR = '.sigil';

/**
 * Prices in USD per million tokens, from the Anthropic pricing page
 * (checked 2026-12-08). They only drive estimates; real spend comes from
 * the cost each provider reports. Override them in .sigil/config.json.
 */
export const DEFAULT_PRICING = {
  haiku: { input: 0.1, output: 0.5, cacheRead: 0.01 },
  sonnet: { input: 2, output: 10, cacheRead: 0.1 },
  opus: { input: 4, output: 20, cacheRead: 0.2 },
  fable: { input: 8, output: 40, cacheRead: 0.2 },
  local: { input: 0, output: 0, cacheRead: 0 },
};

export const DEFAULT_CONFIG = {
  schema: 1,
  provider: 'claude',
  fallbackProviders: [],
  tiers: { small: 'haiku', medium: 'sonnet', large: 'opus' },
  concurrency: 3,
  mode: 'ask',
  maxTurnsPerTask: 40,
  taskTimeoutMinutes: 30,
  budgets: { perRunUsd: 5, perTaskUsd: 2, perDayUsd: 25, perProjectUsd: null },
  pricing: DEFAULT_PRICING,
  verify: { reviewer: true, claimCheck: true, flakyReruns: 2, blockOnRed: true },
  memory: { maxEntries: 500, maxContextTokens: 1500, defaultTtlDays: 180, scope: 'local' },
  context: { maxTokens: 12000, maxFiles: 12 },
  loopGuard: { windowSize: 8, maxRepeats: 3, maxIdleTurns: 12 },
  notify: { desktop: false, ntfyTopic: null, ntfyServer: 'https://ntfy.sh', slackWebhookEnv: 'SIGIL_SLACK_WEBHOOK' },
  telemetry: { enabled: false, otlpEndpoint: null, headersEnv: 'SIGIL_OTLP_HEADERS' },
  offline: false,
  providers: {
    claude: { command: 'claude', extraArgs: [] },
    codex: { command: 'codex', extraArgs: [] },
    command: { template: null },
  },
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Deep merge user config over defaults, ignoring dangerous keys. */
export function mergeConfig(base, override) {
  if (!isPlainObject(override)) return structuredClone(base);
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(override)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = mergeConfig(out[k], v);
    else out[k] = structuredClone(v);
  }
  return out;
}

export function sigilDir(root) {
  return join(root, SIGIL_DIR);
}

export function configPath(root) {
  return join(sigilDir(root), 'config.json');
}

/** Validate config values that would cause unsafe or broken behaviour. */
export function validateConfig(cfg) {
  const problems = [];
  if (!['claude', 'codex', 'command', 'scripted'].includes(cfg.provider)) problems.push(`provider must be claude, codex, command or scripted (got ${cfg.provider})`);
  if (!['ask', 'auto'].includes(cfg.mode)) problems.push(`mode must be ask or auto (got ${cfg.mode})`);
  if (!Number.isInteger(cfg.concurrency) || cfg.concurrency < 1 || cfg.concurrency > 16) problems.push('concurrency must be an integer from 1 to 16');
  for (const [k, v] of Object.entries(cfg.budgets || {})) {
    if (v !== null && (typeof v !== 'number' || v < 0)) problems.push(`budgets.${k} must be a positive number or null`);
  }
  if (cfg.offline && ['claude', 'codex'].includes(cfg.provider)) problems.push('offline mode needs provider "command" pointing at a local model');
  return problems;
}

/** Load project config merged over defaults. */
export function loadConfig(root) {
  const user = readJSON(configPath(root), {});
  const cfg = mergeConfig(DEFAULT_CONFIG, user);
  const problems = validateConfig(cfg);
  if (problems.length) throw new SigilError('CONFIG_INVALID', `Invalid .sigil/config.json:\n- ${problems.join('\n- ')}`, { problems });
  return cfg;
}

export function saveConfig(root, cfg) {
  writeJSON(configPath(root), cfg);
}

/** Resolve a tier name (small/medium/large) or a model name to a model id. */
export function resolveModel(cfg, tierOrModel) {
  return cfg.tiers[tierOrModel] || tierOrModel || cfg.tiers.medium;
}

/** Pricing entry for a model id or alias, matched by family name. */
export function priceFor(cfg, model) {
  const m = String(model || '').toLowerCase();
  for (const family of Object.keys(cfg.pricing)) {
    if (m.includes(family)) return cfg.pricing[family];
  }
  return cfg.pricing.sonnet || DEFAULT_PRICING.sonnet;
}
