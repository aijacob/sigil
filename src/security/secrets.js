/**
 * Secrets scanner. Runs on every memory write, receipt, notification,
 * telemetry export and outbound prompt, and on diffs in the security gate.
 */

const PATTERNS = [
  // Built from parts so secret scanners do not mistake this source file for a key.
  { type: 'private-key', re: new RegExp(`-----BEGIN (?:[A-Z0-9 ]+ )?${'PRIVATE'} KEY-----[\\s\\S]*?-----END (?:[A-Z0-9 ]+ )?${'PRIVATE'} KEY-----`, 'g') },
  { type: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { type: 'aws-secret-key', re: /aws_secret_access_key\s*[=:]\s*["']?[A-Za-z0-9/+=]{40}/gi },
  { type: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { type: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g },
  { type: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { type: 'openai-key', re: /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { type: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g },
  { type: 'slack-webhook', re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/g },
  { type: 'stripe-key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { type: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { type: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { type: 'url-credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]{3,}@[^\s/]+/gi },
];

const ASSIGNMENT = /\b(password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|auth[_-]?token|token|client[_-]?secret)\b\s*[:=]\s*["']([^"'\s]{8,})["']/gi;
const PLACEHOLDER = /^(?:x+|\*+|changeme|change_me|password|secret|example|your[_-].*|<.*>|\$\{.*\}|\{\{.*\}\}|process\.env.*|null|undefined|todo|redacted.*)$/i;

/** Shannon entropy in bits per character. */
export function entropy(s) {
  if (!s) return 0;
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) || 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function mask(value) {
  if (value.length <= 8) return '*'.repeat(value.length);
  return value.slice(0, 4) + '…' + value.slice(-2);
}

/**
 * Find secrets in text.
 * @param {string} text
 * @returns {{ type: string, index: number, length: number, preview: string }[]}
 */
export function scanSecrets(text) {
  if (!text || typeof text !== 'string') return [];
  const findings = [];
  const taken = [];
  const overlaps = (start, end) => taken.some(([s, e]) => start < e && end > s);
  for (const { type, re } of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const start = m.index;
      const end = start + m[0].length;
      if (!overlaps(start, end)) {
        taken.push([start, end]);
        findings.push({ type, index: start, length: m[0].length, preview: mask(m[0]) });
      }
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  ASSIGNMENT.lastIndex = 0;
  let m;
  while ((m = ASSIGNMENT.exec(text))) {
    const value = m[2];
    if (PLACEHOLDER.test(value) || entropy(value) < 3.0) continue;
    const start = m.index + m[0].lastIndexOf(value);
    const end = start + value.length;
    if (overlaps(start, end)) continue;
    taken.push([start, end]);
    findings.push({ type: `assigned-${m[1].toLowerCase().replace(/[^a-z]/g, '')}`, index: start, length: value.length, preview: mask(value) });
  }
  return findings.sort((a, b) => a.index - b.index);
}

/**
 * Replace every secret with a [REDACTED:type] marker.
 * @param {string} text
 * @returns {{ text: string, count: number, types: string[] }}
 */
export function redactSecrets(text) {
  if (!text || typeof text !== 'string') return { text: text ?? '', count: 0, types: [] };
  const findings = scanSecrets(text);
  if (!findings.length) return { text, count: 0, types: [] };
  let out = '';
  let last = 0;
  for (const f of findings) {
    out += text.slice(last, f.index) + `[REDACTED:${f.type}]`;
    last = f.index + f.length;
  }
  out += text.slice(last);
  return { text: out, count: findings.length, types: [...new Set(findings.map((f) => f.type))] };
}

/** Convenience: redact and return only the text. */
export function redact(text) {
  return redactSecrets(text).text;
}

/** Deeply redact strings inside a JSON-compatible value. */
export function redactDeep(value) {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v);
    return out;
  }
  return value;
}
