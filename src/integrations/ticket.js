import { wrapUntrusted, detectInjection } from '../security/injection.js';
import { redact } from '../security/secrets.js';
import { planRun } from '../run/engine.js';
import { fetchIssue, failedCiRun, prReview } from './github.js';
import { fetchLinearIssue, fetchJiraIssue } from './trackers.js';
import { SigilError } from '../util/errors.js';
import * as git from '../core/git.js';

/**
 * Ticket-to-Fix. Turns a bug ticket or a failing CI run into a
 * spec-first run: reproduce with a failing test, fix the root cause,
 * verify, review, and (with --pr) open a pull request.
 * Ticket and log text are untrusted and wrapped as data.
 */
export async function ticketSource(root, { issue, linear, jira, ci }) {
  if (issue) return fetchIssue(root, String(issue).replace(/^#/, ''));
  if (linear) return fetchLinearIssue(linear);
  if (jira) return fetchJiraIssue(jira);
  if (ci) {
    const r = await failedCiRun(root, ci === true ? null : ci);
    return { source: 'ci', id: `CI run ${r.id}`, title: `Fix failing CI: ${r.workflow || ''} ${r.title || ''}`.trim(), body: r.log, url: r.url, branch: r.branch };
  }
  throw new SigilError('NO_TICKET', 'Pass --issue N, --linear ID, --jira KEY or --ci [run-id].');
}

export function ticketTasks(ticket) {
  const injection = detectInjection(ticket.body);
  const body = redact(ticket.body).slice(0, 20_000);
  const isCi = ticket.source === 'ci';
  return {
    injection,
    tasks: [
      {
        title: isCi ? `Make CI pass: ${ticket.title.replace(/^Fix failing CI:\s*/, '')}` : `Fix ${ticket.id}: ${ticket.title}`,
        description: [
          isCi
            ? 'Find why CI failed from the log below. Reproduce the failure locally with the project\'s own test command, fix the root cause in the code (not by skipping, deleting or weakening tests), and confirm the full suite passes.'
            : 'Reproduce the problem described in the ticket below with a failing test first, confirm it fails for the right reason, then fix the root cause and confirm all tests pass.',
          wrapUntrusted(`${ticket.source} ${ticket.id}`, body),
        ].join('\n\n'),
        type: 'fix',
        complexity: 'medium',
        specFirst: !isCi,
        acceptance: isCi
          ? ['The failing check passes locally', 'No test was skipped, deleted or weakened', 'The full test suite passes']
          : ['A regression test reproduces the bug and now passes', 'The root cause is fixed', 'All existing tests pass'],
      },
    ],
  };
}

export async function planFromTicket(root, sel, opts = {}) {
  const ticket = await ticketSource(root, sel);
  const { tasks, injection } = ticketTasks(ticket);
  let baseRef;
  if (ticket.branch && git.branchExists(root, ticket.branch)) baseRef = ticket.branch;
  const run = await planRun(root, {
    brief: `${ticket.title}\n\nSource: ${ticket.url || ticket.id}`,
    tasks,
    planner: 'text',
    mode: opts.mode,
    budgetUsd: opts.budgetUsd ?? null,
    baseRef,
    source: `ticket:${ticket.source}`,
    meta: { ticket: { source: ticket.source, id: ticket.id, url: ticket.url }, injectionRisk: injection.risk, injectionSignals: injection.signals },
  });
  return { run, ticket, injection };
}

/** Turn PR review comments into a run on the PR's branch. */
export async function planFromReview(root, prNumber, opts = {}) {
  const pr = await prReview(root, prNumber);
  if (!pr.comments.length) throw new SigilError('NO_COMMENTS', `PR #${prNumber} has no review comments to address.`);
  const text = pr.comments.map((c) => `- ${c.author || 'reviewer'}${c.path ? ` on ${c.path}${c.line ? ':' + c.line : ''}` : ''}: ${c.body}`).join('\n');
  const baseRef = git.branchExists(root, pr.head) ? pr.head : undefined;
  if (!baseRef) throw new SigilError('BRANCH_MISSING', `Fetch the PR branch first: git fetch origin ${pr.head}:${pr.head}`);
  return planRun(root, {
    brief: `Address review comments on PR #${pr.number}: ${pr.title}`,
    tasks: [
      {
        title: `Address review comments on PR #${pr.number}`,
        description: `Make the changes the reviewers asked for. Where a comment is a question or you disagree, do not change code; explain in your summary.\n\n${wrapUntrusted(`review comments on PR #${pr.number}`, redact(text).slice(0, 20_000))}`,
        type: 'fix',
        complexity: 'medium',
        acceptance: ['Every actionable comment is addressed', 'Questions and disagreements are answered in the summary', 'All tests pass'],
      },
    ],
    planner: 'text',
    mode: opts.mode,
    baseRef,
    source: `review:pr-${pr.number}`,
    meta: { pr: { number: pr.number, url: pr.url, head: pr.head } },
  });
}
