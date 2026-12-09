const force = process.env.FORCE_COLOR;
const enabled = !process.env.NO_COLOR && (force !== undefined && force !== '' ? !['0', 'false'].includes(force) : Boolean(process.stdout.isTTY));

const wrap = (open, close) => (s) => (enabled ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39),
};

export const sym = {
  ok: enabled ? c.green('✓') : '[ok]',
  fail: enabled ? c.red('✗') : '[fail]',
  warn: enabled ? c.yellow('!') : '[warn]',
  dot: enabled ? c.gray('·') : '-',
  arrow: enabled ? c.cyan('→') : '->',
};

/** Strip ANSI escape codes, used when writing to files. */
export function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/\x1b\[[0-9;]*m/g, '');
}
