import { join, extname } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { estimateTokens } from '../util/tokens.js';
import { wrapUntrusted } from '../security/injection.js';
import { redact } from '../security/secrets.js';
import { tryConfine } from '../util/paths.js';
import { searchMemory } from '../memory/store.js';
import { approvedRules } from '../memory/rules.js';
import { matchAny } from '../util/glob.js';
import { isProbablyBinary } from '../util/fs.js';

const OUTLINE_RE = {
  js: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s+\w+|class\s+\w+|(?:const|let)\s+\w+\s*=\s*(?:async\s*)?\(|interface\s+\w+|type\s+\w+\s*=)/,
  py: /^\s*(?:async\s+)?(?:def|class)\s+\w+/,
  go: /^\s*(?:func|type)\s+/,
  rs: /^\s*(?:pub\s+)?(?:fn|struct|enum|trait|impl)\s+/,
};

function outline(text, ext) {
  const lang = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'].includes(ext) ? 'js' : ext === '.py' ? 'py' : ext === '.go' ? 'go' : ext === '.rs' ? 'rs' : null;
  if (!lang) return null;
  return text
    .split('\n')
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => OUTLINE_RE[lang].test(l))
    .slice(0, 40)
    .map(({ l, i }) => `${String(i + 1).padStart(5)}: ${l.trim().slice(0, 140)}`)
    .join('\n');
}

/**
 * Context compiler. Gives each agent only what its task needs: approved
 * rules, relevant memory, the content of small target files and outlines
 * of larger ones, within a token budget. Untrusted content (files, other
 * agents' output, agent-written memory) is wrapped as data. The returned
 * breakdown feeds the overhead meter.
 */
export function compileContext({ root, workdir, task, cfg, policy, depSummaries = [], guidance = [] }) {
  const maxTokens = cfg.context?.maxTokens ?? 12000;
  const maxFiles = cfg.context?.maxFiles ?? 12;
  const sections = [];
  const breakdown = { rules: 0, memory: 0, files: 0, deps: 0, guidance: 0 };
  let used = 0;
  const push = (key, text) => {
    const t = estimateTokens(text);
    sections.push(text);
    breakdown[key] += t;
    used += t;
  };

  const rules = approvedRules(root);
  if (rules.length) push('rules', `## Project rules (approved by the team)\n${rules.map((r) => `- ${r}`).join('\n')}`);

  if (guidance.length) push('guidance', `## Guidance from the person running this task\n${guidance.map((g) => `- ${g}`).join('\n')}`);

  const mem = searchMemory(root, `${task.title} ${task.description} ${(task.files || []).join(' ')}`, { limit: 8, maxTokens: cfg.memory?.maxContextTokens ?? 1500 });
  if (mem.length) {
    const trusted = mem.filter((m) => m.source === 'user');
    const other = mem.filter((m) => m.source !== 'user');
    let text = '## Project memory';
    if (trusted.length) text += '\n' + trusted.map((m) => `- ${m.text}`).join('\n');
    if (other.length) text += '\n' + wrapUntrusted('notes written by earlier agents', other.map((m) => `- ${m.text}`).join('\n'));
    push('memory', text);
  }

  if (depSummaries.length) {
    push('deps', '## Work already done by tasks this one depends on\n' + depSummaries.map((d) => wrapUntrusted(`summary of task ${d.id}`, `${d.title}: ${d.summary}`)).join('\n'));
  }

  const included = [];
  const outlined = [];
  const fileBlocks = [];
  for (const rel of (task.files || []).slice(0, maxFiles)) {
    if (matchAny(policy.deny.paths, rel)) continue;
    const full = tryConfine(workdir, rel);
    if (!full || !existsSync(full)) continue;
    let buf;
    try {
      buf = readFileSync(full);
    } catch {
      continue;
    }
    if (isProbablyBinary(buf)) continue;
    const text = redact(buf.toString('utf8'));
    const tokens = estimateTokens(text);
    if (used + tokens <= maxTokens * 0.8 && tokens <= 4000) {
      fileBlocks.push(wrapUntrusted(`file ${rel}`, text));
      included.push(rel);
      used += tokens;
      breakdown.files += tokens;
    } else {
      const ol = outline(text, extname(rel).toLowerCase());
      if (ol) {
        const block = wrapUntrusted(`outline of ${rel} (${text.split('\n').length} lines; read the file for full content)`, ol);
        const t = estimateTokens(block);
        if (used + t <= maxTokens) {
          fileBlocks.push(block);
          outlined.push(rel);
          used += t;
          breakdown.files += t;
        }
      }
    }
  }
  if (fileBlocks.length) sections.push('## Files most likely involved\n' + fileBlocks.join('\n'));
  const missing = (task.files || []).filter((f) => !included.includes(f) && !outlined.includes(f));
  if (missing.length) sections.push(`## Other paths that may be involved (may not exist yet)\n${missing.map((f) => `- ${f}`).join('\n')}`);

  const text = sections.join('\n\n');
  return { text, tokens: estimateTokens(text), breakdown, files: { included, outlined, missing } };
}

/** The structured report every task agent returns. */
export const TASK_REPORT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'blocked', 'needs_input'] },
    summary: { type: 'string' },
    claims: { type: 'array', items: { type: 'string' } },
    commandsRun: { type: 'array', items: { type: 'object', properties: { command: { type: 'string' }, exitCode: { type: 'integer' } }, required: ['command', 'exitCode'] } },
    decisions: { type: 'array', items: { type: 'object', properties: { decision: { type: 'string' }, why: { type: 'string' } }, required: ['decision', 'why'] } },
    lessons: { type: 'array', items: { type: 'string' } },
    question: { type: 'string' },
  },
  required: ['status', 'summary', 'claims', 'commandsRun'],
};

/** Build the user prompt for a task agent. */
export function taskPrompt(task, context, { specFirst = false, variantHint = null, retryFeedback = null } = {}) {
  const parts = [
    `# Task ${task.id}: ${task.title}`,
    task.description ? `## What done looks like\n${task.description}` : '',
    task.acceptance?.length ? `## Acceptance criteria\n${task.acceptance.map((a) => `- ${a}`).join('\n')}` : '',
    specFirst
      ? '## Spec first\nBefore changing application code, write tests that encode the acceptance criteria. Run them and confirm they fail for the right reason. Then implement until they pass.'
      : '',
    variantHint ? `## Approach for this attempt\n${variantHint}` : '',
    retryFeedback ? `## Your previous attempt did not pass verification\n${wrapUntrusted('verification output', retryFeedback)}\nFix the cause, then verify again.` : '',
    context.text,
    `## When you finish
Reply with a JSON report: status (done, blocked or needs_input), a plain-English summary, claims (each specific thing you
changed or verified), commandsRun (every command with its exit code), decisions (with why), lessons worth remembering for
this project, and a question if you are blocked. Only claim what you actually did and checked.`,
  ];
  return parts.filter(Boolean).join('\n\n');
}
