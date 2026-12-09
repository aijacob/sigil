const cache = new Map();

/**
 * Convert a glob to a RegExp. Supports `**`, `*`, `?` and `{a,b}`.
 * Paths are matched in POSIX form, relative to the project root.
 * @param {string} glob
 */
export function globToRegExp(glob) {
  if (cache.has(glob)) return cache.get(glob);
  let re = '';
  let i = 0;
  let inGroup = false;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        // `**/` matches zero or more directories; a trailing `**` matches anything.
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 3;
        } else {
          re += '.*';
          i += 2;
        }
        continue;
      }
      re += '[^/]*';
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '{') {
      inGroup = true;
      re += '(?:';
    } else if (ch === '}' && inGroup) {
      inGroup = false;
      re += ')';
    } else if (ch === ',' && inGroup) {
      re += '|';
    } else if ('\\^$.|+()[]'.includes(ch)) {
      re += '\\' + ch;
    } else {
      re += ch;
    }
    i++;
  }
  const out = new RegExp('^' + re + '$');
  cache.set(glob, out);
  return out;
}

/** True when the POSIX path matches the glob. A glob without a slash also matches by base name. */
export function matchGlob(glob, path) {
  const p = path.replace(/\\/g, '/').replace(/^\.\//, '');
  if (globToRegExp(glob).test(p)) return true;
  if (!glob.includes('/')) {
    const base = p.slice(p.lastIndexOf('/') + 1);
    return globToRegExp(glob).test(base);
  }
  return false;
}

export function matchAny(globs, path) {
  return (globs || []).some((g) => matchGlob(g, path));
}
