import { matchAny } from '../util/glob.js';
import { scanSecrets } from './secrets.js';
import { risksForPaths } from '../plan/risk.js';
import { run, which } from '../util/exec.js';

const RISKY_PATTERNS = [
  { id: 'eval', severity: 'high', re: /\beval\s*\(|new\s+Function\s*\(/, message: 'dynamic code execution (eval / new Function)' },
  { id: 'shell-exec', severity: 'high', re: /\b(?:exec|execSync)\s*\(\s*`|shell\s*=\s*True|os\.system\s*\(|subprocess\.\w+\([^)]*shell\s*=\s*True/, message: 'command built from a string and run through a shell' },
  { id: 'sql-concat', severity: 'high', re: /(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*["'`]\s*\+\s*\w|(?:query|execute|raw)\s*\(\s*`[^`]*\$\{|f["'](?:SELECT|INSERT|UPDATE|DELETE)\b[^"']*\{/i, message: 'SQL built by string concatenation (injection risk); use parameters' },
  { id: 'tls-off', severity: 'high', re: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0|verify\s*=\s*False|InsecureSkipVerify\s*:\s*true|CURLOPT_SSL_VERIFYPEER\s*,\s*(?:0|false)/, message: 'TLS certificate verification disabled' },
  { id: 'raw-html', severity: 'medium', re: /dangerouslySetInnerHTML|\.innerHTML\s*=|v-html=|\|\s*safe\b|mark_safe\(/, message: 'raw HTML injection point (XSS risk); make sure the input is sanitised' },
  { id: 'unsafe-deserialize', severity: 'high', re: /pickle\.loads?\(|yaml\.load\((?![^)]*SafeLoader)|unserialize\(|Marshal\.load/, message: 'unsafe deserialisation of possibly untrusted data' },
  { id: 'weak-hash', severity: 'medium', re: /\b(?:md5|sha1)\b[^\n]{0,40}\bpassword|createHash\(\s*['"](?:md5|sha1)['"]\)/i, message: 'weak hash (MD5/SHA-1), unsafe for passwords or signatures' },
  { id: 'cors-any', severity: 'medium', re: /Access-Control-Allow-Origin['"]?\s*[,:]\s*['"]\*['"]|origin\s*:\s*['"]\*['"]/, message: 'CORS allows every origin' },
  { id: 'debug-on', severity: 'low', re: /\bDEBUG\s*=\s*True\b|app\.debug\s*=\s*true/i, message: 'debug mode enabled' },
];

/** Added lines from a unified diff, with their file and line numbers. */
export function addedLines(diffText) {
  const out = [];
  let file = null;
  let line = 0;
  for (const raw of String(diffText).split('\n')) {
    if (raw.startsWith('+++ ')) {
      file = raw.slice(4).replace(/^b\//, '').trim();
      continue;
    }
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (raw.startsWith('+') && !raw.startsWith('+++')) {
      out.push({ file, line, text: raw.slice(1) });
      line++;
    } else if (!raw.startsWith('-')) {
      line++;
    }
  }
  return out;
}

const DEP_FILES = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|requirements[^/]*\.txt|poetry\.lock|uv\.lock)$/;

/**
 * Pre-merge security gate on a diff. Blocking findings stop the merge:
 * secrets, protected paths, too many files, and high-severity dependency
 * vulnerabilities. Risky code patterns are reported for the reviewer and
 * the person, and block only when high severity and the policy asks.
 */
export async function securityGate({ diffText, changedFiles, policy, workdir, offline = false, runAudits = true }) {
  const blocking = [];
  const warnings = [];
  for (const f of changedFiles) {
    if (matchAny(policy.deny.paths, f)) blocking.push({ id: 'protected-path', file: f, message: `changes a protected path (${f})` });
  }
  if (policy.maxFilesChanged && changedFiles.length > policy.maxFilesChanged) {
    blocking.push({ id: 'too-many-files', message: `changes ${changedFiles.length} files, over the policy limit of ${policy.maxFilesChanged}` });
  }
  for (const l of addedLines(diffText)) {
    for (const s of scanSecrets(l.text)) blocking.push({ id: 'secret', file: l.file, line: l.line, message: `adds what looks like a ${s.type} (${s.preview})` });
    for (const p of RISKY_PATTERNS) {
      if (p.re.test(l.text)) warnings.push({ id: p.id, severity: p.severity, file: l.file, line: l.line, message: p.message });
    }
  }
  if (policy.blockOnHighRiskPatterns) {
    for (const w of warnings.filter((x) => x.severity === 'high')) blocking.push({ ...w, id: `pattern-${w.id}` });
  }
  const audits = [];
  if (runAudits && !offline && changedFiles.some((f) => DEP_FILES.test(f))) {
    if (changedFiles.some((f) => /package-lock\.json$/.test(f)) && which('npm')) {
      const r = await run('npm', ['audit', '--json', '--audit-level=high'], { cwd: workdir, timeoutMs: 120_000 });
      try {
        const data = JSON.parse(r.stdout);
        const v = data.metadata?.vulnerabilities || {};
        audits.push({ tool: 'npm audit', critical: v.critical || 0, high: v.high || 0, moderate: v.moderate || 0 });
        if ((v.critical || 0) + (v.high || 0) > 0) blocking.push({ id: 'vulnerable-dependency', message: `npm audit reports ${v.critical || 0} critical and ${v.high || 0} high vulnerabilities` });
      } catch {
        audits.push({ tool: 'npm audit', error: 'could not read npm audit output' });
      }
    }
    if (changedFiles.some((f) => /requirements|poetry\.lock|uv\.lock/.test(f)) && which('pip-audit')) {
      const r = await run('pip-audit', ['-f', 'json'], { cwd: workdir, timeoutMs: 180_000 });
      try {
        const data = JSON.parse(r.stdout);
        const deps = Array.isArray(data) ? data : data.dependencies || [];
        const vulns = deps.reduce((n, d) => n + (d.vulns?.length || 0), 0);
        audits.push({ tool: 'pip-audit', vulnerabilities: vulns });
        if (vulns > 0) blocking.push({ id: 'vulnerable-dependency', message: `pip-audit reports ${vulns} known vulnerabilities` });
      } catch {
        audits.push({ tool: 'pip-audit', error: 'could not read pip-audit output' });
      }
    }
  }
  return { passed: blocking.length === 0, blocking, warnings, audits, risks: risksForPaths(changedFiles) };
}
