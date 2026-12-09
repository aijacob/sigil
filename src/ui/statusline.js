import { listRuns } from '../core/state.js';
import { killSwitchOn } from '../run/control.js';
import { usd } from '../util/tokens.js';

/**
 * One-line status for Claude Code's status line. Kept fast: it reads
 * run files only and prints plain text.
 */
export function statusLine(root) {
  if (killSwitchOn(root)) return 'sigil ■ kill switch ON';
  const runs = listRuns(root);
  const active = runs.find((r) => ['running', 'waiting', 'paused', 'planned'].includes(r.status));
  if (!active) {
    const last = runs[0];
    return last ? `sigil ▸ idle · last run ${last.status}` : 'sigil ▸ idle';
  }
  const states = Object.values(active.tasks);
  const done = states.filter((s) => s.status === 'done').length;
  const approvals = states.filter((s) => s.status === 'needs_approval').length + (active.approved ? 0 : 1);
  const stuck = states.filter((s) => s.status === 'stuck').length;
  const budget = active.budget?.perRunUsd != null ? `/${usd(active.budget.perRunUsd)}` : '';
  return [`sigil ▸ ${active.status} ${done}/${states.length}`, `${usd(active.totals?.costUsd || 0)}${budget}`, approvals ? `⚠ ${approvals} approval${approvals > 1 ? 's' : ''}` : null, stuck ? `? ${stuck} stuck` : null].filter(Boolean).join(' · ');
}
