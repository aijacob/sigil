import { SigilError } from '../util/errors.js';

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 7 },
];

function parseField(expr, { name, min, max }) {
  const out = new Set();
  for (const part of expr.split(',')) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) throw new SigilError('CRON_INVALID', `Invalid ${name} field: "${part}"`);
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number);
      lo = a;
      hi = b === undefined ? (m[2] ? max : a) : b;
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (lo < min || hi > max || lo > hi || step < 1) throw new SigilError('CRON_INVALID', `Out of range ${name}: "${part}"`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** Parse a standard 5-field cron expression (minute hour dom month dow). */
export function parseCron(expr) {
  const parts = String(expr).trim().split(/\s+/);
  if (parts.length !== 5) throw new SigilError('CRON_INVALID', 'Cron needs 5 fields: minute hour day-of-month month day-of-week');
  const sets = parts.map((p, i) => parseField(p, FIELDS[i]));
  if (sets[4].has(7)) sets[4].add(0);
  return { sets, domStar: parts[2] === '*', dowStar: parts[4] === '*' };
}

/** True when the cron fires at the given minute (local time). */
export function cronMatches(cron, date) {
  const [min, hour, dom, month, dow] = cron.sets;
  if (!min.has(date.getMinutes()) || !hour.has(date.getHours()) || !month.has(date.getMonth() + 1)) return false;
  const domOk = dom.has(date.getDate());
  const dowOk = dow.has(date.getDay());
  // Standard cron: when both day fields are restricted, either may match.
  if (!cron.domStar && !cron.dowStar) return domOk || dowOk;
  return domOk && dowOk;
}

/** Whether the cron fired at any minute in (since, now]. Checks at most 8 days back. */
export function firedBetween(cron, since, now) {
  const start = new Date(Math.max(since.getTime(), now.getTime() - 8 * 86400000));
  start.setSeconds(0, 0);
  const t = new Date(start.getTime() + 60000);
  while (t <= now) {
    if (cronMatches(cron, t)) return true;
    t.setTime(t.getTime() + 60000);
  }
  return false;
}
