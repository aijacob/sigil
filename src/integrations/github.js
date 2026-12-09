import { run, which } from '../util/exec.js';
import { SigilError } from '../util/errors.js';

async function gh(root, args, timeoutMs = 60_000) {
  if (!which('gh')) throw new SigilError('GH_MISSING', 'The GitHub CLI (gh) is required. Install it and run `gh auth login`.');
  const r = await run('gh', args, { cwd: root, timeoutMs });
  if (r.code !== 0) throw new SigilError('GH_FAILED', `gh ${args.slice(0, 3).join(' ')} failed: ${(r.stderr || r.stdout).trim().slice(0, 800)}`);
  return r.stdout;
}

/** Fetch a GitHub issue (title, body, labels, URL). */
export async function fetchIssue(root, number) {
  if (!/^\d+$/.test(String(number))) throw new SigilError('INVALID_ISSUE', 'Issue number must be digits.');
  const out = await gh(root, ['issue', 'view', String(number), '--json', 'number,title,body,labels,url,state']);
  const i = JSON.parse(out);
  return { source: 'github', id: `#${i.number}`, title: i.title, body: i.body || '', url: i.url, labels: (i.labels || []).map((l) => l.name), state: i.state };
}

/** Issues carrying a label (default "sigil"), for picking up work automatically. */
export async function labelledIssues(root, label = 'sigil', limit = 20) {
  const out = await gh(root, ['issue', 'list', '--label', label, '--state', 'open', '--limit', String(limit), '--json', 'number,title,body,url']);
  return JSON.parse(out).map((i) => ({ source: 'github', id: `#${i.number}`, number: i.number, title: i.title, body: i.body || '', url: i.url }));
}

/**
 * The most recent failed CI run (or a given run id) and its failed-step
 * logs, trimmed to the end where the errors usually are.
 */
export async function failedCiRun(root, runId = null) {
  let id = runId;
  let meta = null;
  if (!id) {
    const list = JSON.parse(await gh(root, ['run', 'list', '--status', 'failure', '--limit', '1', '--json', 'databaseId,displayTitle,headBranch,url,workflowName']));
    if (!list.length) throw new SigilError('NO_FAILED_RUN', 'No failed CI runs found.');
    meta = list[0];
    id = meta.databaseId;
  }
  if (!/^\d+$/.test(String(id))) throw new SigilError('INVALID_RUN', 'CI run id must be digits.');
  const log = await gh(root, ['run', 'view', String(id), '--log-failed'], 180_000);
  if (!meta) meta = JSON.parse(await gh(root, ['run', 'view', String(id), '--json', 'displayTitle,headBranch,url,workflowName']));
  return { id: String(id), title: meta.displayTitle, branch: meta.headBranch, url: meta.url, workflow: meta.workflowName, log: log.length > 30_000 ? '…' + log.slice(-30_000) : log };
}

/** Review comments on a pull request, for `sigil address-review`. */
export async function prReview(root, number) {
  if (!/^\d+$/.test(String(number))) throw new SigilError('INVALID_PR', 'PR number must be digits.');
  const pr = JSON.parse(await gh(root, ['pr', 'view', String(number), '--json', 'number,title,headRefName,baseRefName,url,reviews,comments']));
  const repo = JSON.parse(await gh(root, ['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner;
  const lineComments = JSON.parse(await gh(root, ['api', `repos/${repo}/pulls/${pr.number}/comments`, '--paginate']));
  const items = [
    ...(pr.reviews || []).filter((r) => r.body && r.state !== 'APPROVED').map((r) => ({ author: r.author?.login, body: r.body })),
    ...(pr.comments || []).map((c) => ({ author: c.author?.login, body: c.body })),
    ...lineComments.map((c) => ({ author: c.user?.login, body: c.body, path: c.path, line: c.line || c.original_line })),
  ].filter((c) => c.body && c.body.trim());
  return { number: pr.number, title: pr.title, head: pr.headRefName, base: pr.baseRefName, url: pr.url, comments: items };
}

export async function commentOnPr(root, number, body) {
  await gh(root, ['pr', 'comment', String(number), '--body', body.slice(0, 60_000)]);
}
