import { c, sym } from '../util/color.js';
import { usd, fmtDuration, fmtTokens } from '../util/tokens.js';
import { briefTitle } from '../core/state.js';

const STATUS_COLOR = {
  done: c.green,
  failed: c.red,
  stuck: c.red,
  conflict: c.red,
  stopped: c.red,
  cancelled: c.gray,
  skipped: c.gray,
  running: c.cyan,
  pending: c.gray,
  needs_approval: c.yellow,
  waiting: c.yellow,
  planned: c.yellow,
  paused: c.yellow,
  partial: c.yellow,
};

export function colorStatus(s) {
  return (STATUS_COLOR[s] || ((x) => x))(s);
}

function bar(fraction, width = 20) {
  const f = Math.max(0, Math.min(1, fraction || 0));
  // Any spend shows at least one block, so a small cost never reads as zero.
  const filled = f > 0 ? Math.max(1, Math.round(f * width)) : 0;
  const used = '█'.repeat(filled);
  return (fraction > 1 ? c.red(used) : c.magenta(used)) + c.gray('░'.repeat(width - filled));
}

/** Terminal view of a run, used by `sigil status` and `sigil watch`. */
export function renderRun(run, { alive = false } = {}) {
  const lines = [];
  const cost = run.totals?.costUsd || 0;
  const budget = run.budget?.perRunUsd;
  lines.push(`${c.bold(briefTitle(run.brief).slice(0, 100))}${run.plan.tasks.length > 1 ? c.gray(` (+${run.plan.tasks.length - 1} more)`) : ''}`);
  lines.push(`${c.gray(run.id)}  ${colorStatus(run.status)}${run.approved ? '' : c.yellow('  (waiting for approval)')}${alive ? c.cyan('  ● live') : ''}`);
  if (budget != null) lines.push(`${bar(cost / budget)} ${usd(cost)} of ${usd(budget)}  ${c.gray(`estimate ${usd(run.estimate?.expected)}`)}`);
  else lines.push(`spent ${usd(cost)}  ${c.gray(`estimate ${usd(run.estimate?.expected)}`)}`);
  lines.push('');
  for (const t of run.plan.tasks) {
    const st = run.tasks[t.id];
    const icon = st.status === 'done' ? sym.ok : ['failed', 'stuck', 'conflict'].includes(st.status) ? sym.fail : st.status === 'needs_approval' ? sym.warn : st.status === 'running' ? c.cyan('◐') : sym.dot;
    const meta = [st.model, st.costUsd != null ? usd(st.costUsd) : null, st.reviewScore != null ? `review ${st.reviewScore}/10` : null, st.overheadTokens ? `overhead ${fmtTokens(st.overheadTokens)} tok` : null, st.startedAt && st.finishedAt ? fmtDuration(Date.parse(st.finishedAt) - Date.parse(st.startedAt)) : null].filter(Boolean).join(' · ');
    lines.push(`${icon} ${c.bold(t.id)} ${t.title}  ${colorStatus(st.status)}${t.deps.length ? c.gray(`  after ${t.deps.join(', ')}`) : ''}`);
    if (meta) lines.push(`    ${c.gray(meta)}`);
    if (st.status === 'needs_approval' && t.needsApproval?.length) lines.push(`    ${c.yellow(`needs approval: ${t.needsApproval.join(', ')}`)}`);
    if (st.question) lines.push(`    ${c.yellow('question:')} ${st.question}`);
    if (st.note && st.status !== 'done') lines.push(`    ${c.gray(st.note)}`);
  }
  if (run.finalChecks) {
    lines.push('');
    lines.push(`Final checks: ${run.finalChecks.passed ? c.green('passed') : c.red('failed')}`);
  }
  if (run.regressions?.length) for (const r of run.regressions) lines.push(`${sym.warn} regression: ${r}`);
  if (['done', 'partial'].includes(run.status) && !run.merged) lines.push('', c.gray(`Result branch ${run.resultBranch}. Next: sigil receipt ${run.id} · sigil merge ${run.id} · sigil pr ${run.id}`));
  return lines.join('\n');
}

/** Terminal view of a ghost run. */
export function renderGhost(g, run) {
  const lines = [];
  lines.push(`${c.bold('Ghost run')} ${c.gray(run.id)}: nothing has been changed yet.`);
  lines.push(`Estimate ${c.bold(usd(g.estimate.expected))} (range ${usd(g.estimate.low)} to ${usd(g.estimate.high)}), about ${fmtDuration(g.estimate.seconds * 1000)}. ${c.gray('Estimates are approximate; receipts show real cost.')}`);
  if (run.budget?.autopilotChanges?.length) {
    lines.push(c.yellow('Budget autopilot changed the plan:'));
    for (const ch of run.budget.autopilotChanges) lines.push(`  - ${ch}`);
  }
  if (g.conflictsAvoided.length) lines.push(c.gray(`Sequenced to avoid merge conflicts: ${g.conflictsAvoided.map((x) => `${x.b} after ${x.a} (${x.files.join(', ')})`).join('; ')}`));
  lines.push('');
  g.waves.forEach((wave, i) => lines.push(c.gray(`Wave ${i + 1}: ${wave.join(', ')}${wave.length > 1 ? ' (in parallel)' : ''}`)));
  for (const t of g.tasks) {
    lines.push('');
    lines.push(`${c.bold(t.id)} ${t.title}  ${c.gray(`${t.type} · ${t.complexity} · ${t.model} · ~${usd(t.cost?.expected)}`)}`);
    if (t.willChange.length) lines.push(`  changes: ${t.willChange.join(', ')}`);
    if (t.willCreate.length) lines.push(`  creates: ${t.willCreate.join(', ')}`);
    if (!t.willChange.length && !t.willCreate.length) lines.push(c.gray('  changes: new files only'));
    if (t.willRead?.length) lines.push(c.gray(`  reads: ${t.willRead.join(', ')}`));
    if (t.mayBreak.length) lines.push(`  could affect: ${t.mayBreak.slice(0, 8).join(', ')}${t.mayBreak.length > 8 ? ', …' : ''}`);
    if (t.testsToWatch.length) lines.push(`  tests to watch: ${t.testsToWatch.slice(0, 6).join(', ')}`);
    if (t.risks.length) lines.push(`  ${c.yellow('risk:')} ${t.risks.join(', ')}${t.needsApproval.length ? c.yellow(' · needs explicit approval') : ''}`);
  }
  if (run.plan.questions?.length) {
    lines.push('');
    lines.push(c.yellow('The planner has a question:'));
    for (const q of run.plan.questions) lines.push(`  ? ${q}`);
  }
  return lines.join('\n');
}
