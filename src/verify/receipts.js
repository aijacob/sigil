import { join } from 'node:path';
import { writeAtomic, writeJSON } from '../util/fs.js';
import { sha256, canonicalJSON } from '../util/hash.js';
import { redact, redactDeep } from '../security/secrets.js';
import { usd, fmtTokens, fmtDuration } from '../util/tokens.js';
import { runDir } from '../core/state.js';
import { VERSION } from '../version.js';
import { markSVG, faviconLink } from '../ui/brand.js';

const MAX_DIFF_IN_RECEIPT = 200_000;

/**
 * Seal a receipt: secrets are redacted, then a hash of the canonical
 * content is added. `sigil verify-receipt` recomputes it, so an edited
 * receipt is detectable. The audit chain head is included too, tying the
 * receipt to the tamper-evident log.
 */
export function sealReceipt(body) {
  const clean = redactDeep({ ...body, sigilVersion: VERSION });
  return { ...clean, integrity: { algorithm: 'sha256', hash: sha256(canonicalJSON(clean)) } };
}

export function verifyReceiptIntegrity(receipt) {
  const { integrity, ...body } = receipt;
  if (!integrity?.hash) return false;
  return sha256(canonicalJSON(body)) === integrity.hash;
}

export function receiptPaths(root, runId, name) {
  const dir = join(runDir(root, runId), 'receipts');
  return { dir, json: join(dir, `${name}.json`), md: join(dir, `${name}.md`), html: join(dir, `${name}.html`) };
}

/** Write a receipt as JSON, Markdown and a self-contained HTML page. */
export function writeReceipt(root, runId, name, receipt) {
  const p = receiptPaths(root, runId, name);
  writeJSON(p.json, receipt);
  writeAtomic(p.md, receipt.kind === 'run' ? runMarkdown(receipt) : taskMarkdown(receipt));
  writeAtomic(p.html, receiptHTML(receipt));
  return p;
}

function statusWord(s) {
  return { done: 'Done', failed: 'Failed', stuck: 'Stuck', skipped: 'Skipped', conflict: 'Merge conflict', partial: 'Partly done', cancelled: 'Cancelled', stopped: 'Stopped' }[s] || s;
}

function checkLine(r) {
  const state = r.passed ? 'passed' : r.flaky ? 'flaky (failed, then passed on re-run)' : r.error ? `could not run: ${r.error}` : `failed (exit ${r.code})`;
  const counts = r.counts ? ` · ${r.counts.passed} passed, ${r.counts.failed} failed` : '';
  return `${r.kind}: \`${r.command}\` ${state}${counts}`;
}

export function taskMarkdown(r) {
  const lines = [
    `# Receipt: ${r.task.id} ${r.task.title}`,
    '',
    `**Status:** ${statusWord(r.status)}  `,
    `**Run:** ${r.runId} · **Provider:** ${r.provider || 'n/a'} · **Model:** ${r.model || 'n/a'}  `,
    `**Cost:** ${r.cost.known ? usd(r.cost.usd) : 'not reported by provider'} · **Tokens:** ${fmtTokens(r.cost.tokens.input)} in, ${fmtTokens(r.cost.tokens.output)} out · **Sigil overhead:** ${fmtTokens(r.cost.overheadTokens)} tokens (est.)  `,
    `**Time:** ${fmtDuration(r.durationMs)} · **Branch:** \`${r.branch}\` · **Commit:** \`${(r.commit || '').slice(0, 12)}\``,
    '',
    '## Summary',
    r.report?.summary ? redact(r.report.summary) : '_The agent gave no summary._',
    '',
    '## Files changed',
    r.files.length ? r.files.map((f) => `- \`${f.file}\` (+${f.additions} −${f.deletions})`).join('\n') : '_No files changed._',
    '',
    '## Checks sigil ran',
    r.checks?.results?.length ? r.checks.results.map((c) => `- ${checkLine(c)}`).join('\n') : '_No checks configured for this project._',
    '',
    '## Independent review',
    r.review ? `${r.review.verdict === 'approve' ? 'Approved' : 'Changes requested'} · score ${r.review.score}/10\n\n${r.review.summary}\n${(r.review.findings || []).map((f) => `- **${f.severity}** ${f.file ? `\`${f.file}${f.line ? ':' + f.line : ''}\` ` : ''}${f.issue}${f.fix ? ` Fix: ${f.fix}` : ''}`).join('\n')}` : r.reviewError ? `_Review unavailable: ${r.reviewError}_` : '_Review turned off._',
    '',
    '## Claim check',
    r.claims ? [
      ...r.claims.verified.map((c) => `- ✓ ${c.claim} (${c.evidence})`),
      ...r.claims.contradicted.map((c) => `- ✗ ${c.claim} (${c.evidence})`),
      ...r.claims.unsupported.map((c) => `- ? ${c.claim} (${c.evidence})`),
      ...r.claims.unverifiable.map((c) => `- · ${c.claim} (not checkable)`),
    ].join('\n') || '_No claims made._' : '_Not run._',
    '',
    '## Security gate',
    r.gate ? (r.gate.passed ? 'Passed.' : 'Blocked.') + '\n' + [...r.gate.blocking.map((b) => `- BLOCK ${b.message}${b.file ? ` (${b.file}${b.line ? ':' + b.line : ''})` : ''}`), ...r.gate.warnings.map((w) => `- ${w.severity} ${w.message} (${w.file}:${w.line})`)].join('\n') : '_Not run._',
    '',
    '## Commands the agent says it ran',
    r.report?.commandsRun?.length ? r.report.commandsRun.map((c) => `- \`${c.command}\` exit ${c.exitCode}`).join('\n') : '_None reported._',
    '',
    r.risks?.length ? `## Risk areas\n${r.risks.join(', ')}${r.approvedBy ? ` · approved by ${r.approvedBy}` : ''}\n` : '',
    r.diff ? '## Diff\n\n```diff\n' + r.diff + '\n```\n' : '',
    '---',
    `Audit chain head: \`${r.auditHead}\` · Receipt hash: \`${r.integrity?.hash}\` · sigil ${r.sigilVersion}`,
  ];
  return lines.filter((l) => l !== null).join('\n') + '\n';
}

export function runMarkdown(r) {
  const lines = [
    `# Run receipt: ${r.runId}`,
    '',
    `**Goal:** ${redact(r.brief)}  `,
    `**Status:** ${statusWord(r.status)} · **Tasks:** ${r.tasks.filter((t) => t.status === 'done').length}/${r.tasks.length} done  `,
    `**Cost:** ${usd(r.totals.costUsd)}${r.totals.unknownCost ? ' (some calls did not report cost)' : ''} · **Budget:** ${r.budget?.perRunUsd != null ? usd(r.budget.perRunUsd) : 'none'} · **Time:** ${fmtDuration(r.totals.durationMs)}  `,
    `**Result branch:** \`${r.resultBranch}\` (based on \`${r.base.branch}\` at \`${r.base.sha.slice(0, 12)}\`)`,
    '',
    '## Tasks',
    ...r.tasks.map((t) => `- ${t.status === 'done' ? '✓' : '✗'} **${t.id}** ${t.title} · ${statusWord(t.status)}${t.costUsd != null ? ` · ${usd(t.costUsd)}` : ''}${t.reviewScore != null ? ` · review ${t.reviewScore}/10` : ''}${t.note ? ` · ${t.note}` : ''}`),
    '',
    '## Final verification on the combined result',
    r.finalChecks?.results?.length ? r.finalChecks.results.map((c) => `- ${checkLine(c)}`).join('\n') : '_No checks configured._',
    '',
    r.regressions?.length ? `## Regressions since the last run\n${r.regressions.map((x) => `- ${x}`).join('\n')}\n` : '',
    r.filesChanged?.length ? `## Files changed overall\n${r.filesChanged.map((f) => `- \`${f}\``).join('\n')}\n` : '',
    '---',
    `Audit chain head: \`${r.auditHead}\` · Receipt hash: \`${r.integrity?.hash}\` · sigil ${r.sigilVersion}`,
  ];
  return lines.join('\n') + '\n';
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function mdToHtml(md) {
  // Small, safe Markdown subset: everything is escaped first.
  const out = [];
  let inCode = false;
  let inList = false;
  for (const raw of md.split('\n')) {
    if (raw.startsWith('```')) {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(inCode ? '</code></pre>' : `<pre class="code ${esc(raw.slice(3))}"><code>`);
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      const cls = raw.startsWith('+') && !raw.startsWith('+++') ? 'add' : raw.startsWith('-') && !raw.startsWith('---') ? 'del' : raw.startsWith('@@') ? 'hunk' : '';
      out.push(`<span class="${cls}">${esc(raw)}</span>`);
      continue;
    }
    let line = esc(raw)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/(^|\s)_(.+?)_(?=\s|$)/g, '$1<em>$2</em>')
      .replace(/\s\s$/, '<br>');
    if (/^- /.test(raw)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${line.slice(2)}</li>`);
      continue;
    }
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
    if (/^# /.test(raw)) out.push(`<h1>${line.slice(2)}</h1>`);
    else if (/^## /.test(raw)) out.push(`<h2>${line.slice(3)}</h2>`);
    else if (raw === '---') out.push('<hr>');
    else if (raw.trim()) out.push(`<p>${line}</p>`);
  }
  if (inList) out.push('</ul>');
  if (inCode) out.push('</code></pre>');
  return out.join('\n');
}

/** A self-contained, shareable HTML receipt page (no external requests). */
export function receiptHTML(r) {
  const md = r.kind === 'run' ? runMarkdown(r) : taskMarkdown(r);
  const title = r.kind === 'run' ? `sigil run ${r.runId}` : `sigil receipt ${r.task.id}`;
  const status = r.status === 'done' ? 'ok' : 'bad';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(title)}</title>
${faviconLink()}
<style>
:root{--bg:#fbfaf7;--fg:#1c1b19;--muted:#6b675f;--line:#e4e0d8;--card:#ffffff;--ok:#1f7a4d;--bad:#b3261e;--add:#e6f4ea;--del:#fdecea;--hunk:#eef1f8;--accent:#5b4bd6}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ecebe7;--muted:#a19d94;--line:#2c2b28;--card:#1c1b19;--ok:#5cc28c;--bad:#f2867d;--add:#15301f;--del:#3a1714;--hunk:#1d2233;--accent:#a99cff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:920px;margin:0 auto;padding:32px 16px 64px}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-weight:600;font-size:13px;border:1px solid currentColor}
.badge.ok{color:var(--ok)}.badge.bad{color:var(--bad)}
h1{font-size:24px;margin:8px 0 16px;line-height:1.25}h2{font-size:16px;margin:28px 0 8px;padding-top:16px;border-top:1px solid var(--line)}
code{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--card);border:1px solid var(--line);border-radius:4px;padding:1px 4px}
pre.code{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;overflow:auto;max-height:70vh}
pre.code code{border:0;padding:0;background:none;display:block}pre.code span{display:block;white-space:pre}
.add{background:var(--add)}.del{background:var(--del)}.hunk{background:var(--hunk);color:var(--muted)}
ul{padding-left:20px}li{margin:3px 0}hr{border:0;border-top:1px solid var(--line);margin:32px 0 12px}
p:last-child{color:var(--muted);font-size:12px;word-break:break-all}
.head{display:flex;align-items:center;gap:10px}.brand{color:var(--fg);font-weight:700;letter-spacing:.01em;display:inline-flex;align-items:center;gap:8px}
</style>
</head>
<body>
<main>
<div class="head"><span class="brand">${markSVG({ size: 22 })}sigil</span> <span class="badge ${status}">${esc(statusWord(r.status))}</span></div>
${mdToHtml(md)}
</main>
</body>
</html>
`;
}

/** Truncate and redact a diff for inclusion in a receipt. */
export function receiptDiff(diffText) {
  const red = redact(diffText || '');
  return red.length > MAX_DIFF_IN_RECEIPT ? red.slice(0, MAX_DIFF_IN_RECEIPT) + `\n… truncated (${red.length} characters)` : red;
}
