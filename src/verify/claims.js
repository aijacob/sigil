import { isTestFile } from '../analysis/imports.js';

const PATH_RE = /(?:^|[\s`'"(])((?:[\w.-]+\/)*[\w.-]+\.[a-z0-9]{1,6})(?=$|[\s`'",:;)])/gi;

function mentionedPaths(text) {
  const out = new Set();
  let m;
  PATH_RE.lastIndex = 0;
  while ((m = PATH_RE.exec(text))) {
    const p = m[1];
    if (/^\d+(\.\d+)+$/.test(p) || /^(e\.g|i\.e|etc|vs)\./i.test(p)) continue;
    out.add(p.replace(/^\.\//, ''));
  }
  return [...out];
}

function fileMatches(path, changed) {
  return changed.some((c) => c === path || c.endsWith('/' + path) || path.endsWith('/' + c));
}

function sentences(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((s) => s.length > 3);
}

/**
 * Claim checker. Compares what an agent says it did with the evidence
 * sigil collected itself (the diff and the checks sigil ran). Claims are
 * classed as verified, contradicted (evidence says otherwise),
 * unsupported (no evidence) or unverifiable (not something sigil can check).
 */
export function checkClaims({ report, changedFiles = [], checks = null, diffText = '' }) {
  const claims = [...new Set([...(report?.claims || []), ...sentences(report?.summary)])].slice(0, 40);
  const byKind = (kind) => checks?.results?.filter((r) => r.kind === kind) || [];
  const out = { verified: [], contradicted: [], unsupported: [], unverifiable: [] };
  const testsChanged = changedFiles.some(isTestFile);

  for (const claim of claims) {
    const c = claim.toLowerCase();
    const verdicts = [];
    if (/\b(all |the )?tests? (now |all )?(pass|passes|passed|passing|green|succeed)/.test(c) || /\bpassing tests?\b/.test(c)) {
      const t = byKind('test');
      if (!t.length) verdicts.push(['unsupported', 'no test command is configured, so sigil could not confirm this']);
      else if (t.every((r) => r.passed)) verdicts.push(['verified', 'sigil ran the tests and they passed']);
      else verdicts.push(['contradicted', `sigil ran ${t.map((r) => r.command).join(', ')} and it did not pass`]);
    }
    if (/\b(lint|linter|eslint|ruff)\b.*\b(pass|clean|no (errors|warnings))/.test(c)) {
      const l = byKind('lint');
      if (!l.length) verdicts.push(['unsupported', 'no lint command is configured']);
      else verdicts.push(l.every((r) => r.passed) ? ['verified', 'lint passed'] : ['contradicted', 'lint failed when sigil ran it']);
    }
    if (/\b(type ?check|types?|tsc|mypy)\b.*\b(pass|clean|no errors)/.test(c)) {
      const tc = byKind('typecheck');
      if (tc.length) verdicts.push(tc.every((r) => r.passed) ? ['verified', 'type check passed'] : ['contradicted', 'type check failed when sigil ran it']);
    }
    if (/\b(add|added|adds|wrote|write|writes|created|new)\b.*\btests?\b/.test(c)) {
      verdicts.push(testsChanged ? ['verified', 'the diff changes test files'] : ['contradicted', 'the diff does not touch any test file']);
    }
    if (/\b(no changes|did not change|didn't change|nothing to change|unchanged)\b/.test(c)) {
      verdicts.push(changedFiles.length === 0 ? ['verified', 'the diff is empty'] : ['contradicted', `the diff changes ${changedFiles.length} file(s)`]);
    }
    const paths = mentionedPaths(claim);
    if (paths.length && /\b(updat|chang|modif|add|creat|edit|fix|wrot|remov|delet|renam|refactor|implement)/.test(c)) {
      for (const p of paths) {
        const removedClaim = /\b(remov|delet)/.test(c);
        const inDiff = fileMatches(p, changedFiles) || (removedClaim && diffText.includes(`a/${p}`));
        verdicts.push(inDiff ? ['verified', `${p} is in the diff`] : ['contradicted', `${p} is not in the diff`]);
      }
    }
    if (!verdicts.length) {
      out.unverifiable.push({ claim });
      continue;
    }
    const worst = verdicts.find((v) => v[0] === 'contradicted') || verdicts.find((v) => v[0] === 'unsupported') || verdicts[0];
    out[worst[0]].push({ claim, evidence: worst[1] });
  }

  for (const cr of report?.commandsRun || []) {
    const ours = checks?.results?.find((r) => r.command === String(cr.command).trim());
    if (ours && cr.exitCode === 0 && !ours.passed) {
      out.contradicted.push({ claim: `ran \`${cr.command}\` with exit code 0`, evidence: `sigil ran the same command and got exit code ${ours.code}` });
    }
  }
  if (report?.status === 'done' && changedFiles.length === 0 && !out.verified.some((v) => /diff is empty/.test(v.evidence))) {
    out.unsupported.push({ claim: 'reported the task as done', evidence: 'the diff is empty' });
  }
  return { ...out, ok: out.contradicted.length === 0, checked: claims.length };
}
