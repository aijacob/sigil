import { SigilError } from '../util/errors.js';

/**
 * Linear and Jira issue fetchers. Credentials come from environment
 * variables only: LINEAR_API_KEY, or JIRA_BASE_URL + JIRA_EMAIL +
 * JIRA_API_TOKEN. Nothing is written back to the tracker.
 */
export async function fetchLinearIssue(identifier, env = process.env) {
  if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(identifier)) throw new SigilError('INVALID_ISSUE', 'Linear issue ids look like ENG-123.');
  const key = env.LINEAR_API_KEY;
  if (!key) throw new SigilError('NO_CREDENTIALS', 'Set LINEAR_API_KEY to fetch Linear issues.');
  const url = env.SIGIL_LINEAR_API || 'https://api.linear.app/graphql';
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: key },
    body: JSON.stringify({ query: 'query($id: String!) { issue(id: $id) { identifier title description url } }', variables: { id: identifier } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new SigilError('TRACKER_FAILED', `Linear answered ${res.status}`);
  const data = await res.json();
  const i = data?.data?.issue;
  if (!i) throw new SigilError('NOT_FOUND', `Linear issue ${identifier} not found${data?.errors ? `: ${data.errors[0]?.message}` : ''}`);
  return { source: 'linear', id: i.identifier, title: i.title, body: i.description || '', url: i.url };
}

/** Flatten Atlassian Document Format into plain text. */
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  const inner = (node.content || []).map(adfToText).join(node.type === 'bulletList' || node.type === 'orderedList' ? '\n' : '');
  if (['paragraph', 'heading', 'codeBlock', 'blockquote'].includes(node.type)) return inner + '\n';
  if (node.type === 'listItem') return '- ' + inner.trim() + '\n';
  if (node.type === 'hardBreak') return '\n';
  return inner;
}

export async function fetchJiraIssue(key, env = process.env) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) throw new SigilError('INVALID_ISSUE', 'Jira issue keys look like PROJ-123.');
  const base = env.JIRA_BASE_URL;
  if (!base || !env.JIRA_EMAIL || !env.JIRA_API_TOKEN) throw new SigilError('NO_CREDENTIALS', 'Set JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN to fetch Jira issues.');
  const u = new URL(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,description`, base);
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new SigilError('INSECURE_URL', 'JIRA_BASE_URL must use https.');
  const auth = Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString('base64');
  const res = await fetch(u, { headers: { authorization: `Basic ${auth}`, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new SigilError('TRACKER_FAILED', `Jira answered ${res.status}`);
  const data = await res.json();
  const description = typeof data.fields?.description === 'string' ? data.fields.description : adfToText(data.fields?.description).trim();
  return { source: 'jira', id: data.key, title: data.fields?.summary || key, body: description, url: new URL(`/browse/${data.key}`, base).toString() };
}
