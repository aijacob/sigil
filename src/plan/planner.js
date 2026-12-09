import { walkFiles } from '../util/fs.js';
import { slugify } from '../util/ids.js';
import { SigilError } from '../util/errors.js';
import { validateGraph } from './graph.js';
import { sequenceConflicts } from './conflicts.js';
import { assessTaskRisk, approvalNeeded } from './risk.js';
import { isTestFile } from '../analysis/imports.js';

export const TASK_TYPES = ['feature', 'fix', 'test', 'docs', 'refactor', 'perf', 'security', 'chore'];
export const COMPLEXITY = ['small', 'medium', 'large'];

const STOP = new Set('the a an and or of to in on for with from by is are be this that it as at into add make use new update fix create change remove get set all any should must can will when then than more less our your its src lib app js ts jsx tsx py go rs md json file files code test tests'.split(' '));
const PATH_IN_TEXT = /(?:^|[\s`'"(])((?:[\w.-]+\/)*[\w-]+\.[a-z0-9]{1,6})(?=$|[\s`'",:;)])/gi;

/** File paths written out in the task text, such as src/b.js or README.md. */
export function mentionedPaths(text) {
  const out = [];
  for (const m of String(text).matchAll(PATH_IN_TEXT)) {
    const p = m[1].replace(/^\.\//, '');
    if (/^\d+(\.\d+)+$/.test(p) || /^(e\.g|i\.e|etc|vs)\./i.test(p) || p.includes('..')) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** Words worth matching against file paths. */
export function keywords(text) {
  return [...new Set(String(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)))];
}

/**
 * Rank project files by how well their paths match the task wording.
 * This is a path-based heuristic; the model refines it when it plans.
 */
export function predictFiles(text, files, limit = 6) {
  const words = keywords(text);
  if (!words.length) return [];
  const scored = [];
  for (const f of files) {
    const lower = f.toLowerCase();
    const parts = lower.split(/[^a-z0-9]+/);
    let score = 0;
    for (const w of words) {
      if (parts.includes(w)) score += 3;
      else if (lower.includes(w)) score += 1;
      else if (w.length > 4 && parts.some((p) => p.startsWith(w.slice(0, 5)))) score += 1;
    }
    if (score > 0) scored.push({ f, score: score - (isTestFile(f) ? 0.5 : 0) - f.split('/').length * 0.05 });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.f);
}

function guessType(text) {
  const t = text.toLowerCase();
  if (/\b(test|tests|coverage|spec)\b/.test(t)) return 'test';
  if (/\b(doc|docs|document|documents|readme|documentation|comments?|changelog)\b/.test(t)) return 'docs';
  if (/\b(fix|bug|error|crash|broken|regression|issue)\b/.test(t)) return 'fix';
  if (/\b(refactor|rename|clean ?up|extract|simplify)\b/.test(t)) return 'refactor';
  if (/\b(perf|performance|slow|speed|cache|n\+1|index|lazy)\b/.test(t)) return 'perf';
  if (/\b(security|vulnerab|xss|csrf|injection|sanitize|cve)\b/.test(t)) return 'security';
  if (/\b(bump|upgrade|dependency|deps|chore|config|lint)\b/.test(t)) return 'chore';
  return 'feature';
}

function guessComplexity(text, files) {
  const len = text.length;
  if (len < 80 && files.length <= 2) return 'small';
  if (len > 400 || files.length > 5) return 'large';
  return 'medium';
}

function roleForType(type) {
  return { test: 'tester', docs: 'docs', security: 'builder' }[type] || 'builder';
}

/**
 * Fill defaults, predict files, assess risk and validate a list of tasks.
 * @param {object[]} raw
 * @param {{ root: string, policy: object, files?: string[] }} ctx
 */
export function normalizeTasks(raw, ctx) {
  const files = ctx.files || walkFiles(ctx.root);
  const fileSet = new Set(files);
  const idMap = new Map();
  const tasks = raw.map((r, i) => {
    const id = `t${i + 1}`;
    if (r.id) idMap.set(String(r.id), id);
    idMap.set(String(i + 1), id);
    idMap.set(id, id);
    const title = String(r.title || '').trim().slice(0, 160);
    if (!title) throw new SigilError('PLAN_INVALID', `Task ${i + 1} has no title`);
    const description = String(r.description || '').trim().slice(0, 4000);
    const text = `${title}\n${description}`;
    const named = (Array.isArray(r.files) ? r.files : []).map((f) => String(f).replace(/^\.\//, '')).filter((f) => !f.includes('..') && !f.startsWith('/'));
    const mentioned = mentionedPaths(text).map((m) => (fileSet.has(m) ? m : files.find((f) => f.endsWith('/' + m)) || m));
    const predicted = named.length ? named : mentioned.length ? mentioned : predictFiles(text, files);
    const type = TASK_TYPES.includes(r.type) ? r.type : guessType(text);
    const complexity = COMPLEXITY.includes(r.complexity) ? r.complexity : guessComplexity(text, predicted);
    return {
      id,
      slug: slugify(title, 32),
      title,
      description,
      type,
      complexity,
      role: r.role || roleForType(type),
      files: predicted,
      newFiles: predicted.filter((f) => !fileSet.has(f)),
      acceptance: Array.isArray(r.acceptance) ? r.acceptance.map(String).slice(0, 12) : [],
      deps: Array.isArray(r.deps) ? r.deps.map(String) : [],
      specFirst: Boolean(r.specFirst),
      tournament: Number.isInteger(r.tournament) ? Math.min(Math.max(r.tournament, 0), 4) : 0,
      tier: r.tier || null,
    };
  });
  for (const t of tasks) {
    t.deps = [...new Set(t.deps.map((d) => idMap.get(d)).filter(Boolean))].filter((d) => d !== t.id);
  }
  const { tasks: sequenced, conflicts } = sequenceConflicts(tasks);
  for (const t of sequenced) {
    t.risks = assessTaskRisk(t);
    t.needsApproval = approvalNeeded(t.risks, ctx.policy);
  }
  validateGraph(sequenced);
  return { tasks: sequenced, conflicts };
}

/**
 * Turn a brief into tasks without a model, when the brief is already a
 * list (markdown checkboxes, bullets or numbered lines). Otherwise the
 * whole brief becomes one task. Dependencies use "(after 1)" or "(after t1)".
 */
export function tasksFromText(brief) {
  const lines = String(brief).split('\n');
  const items = [];
  const header = [];
  for (const line of lines) {
    const m = line.match(/^\s*(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/);
    if (m) items.push(m[1].trim());
    else if (!items.length && line.trim()) header.push(line.trim());
  }
  if (items.length >= 2) {
    return items.map((text) => {
      const deps = [...text.matchAll(/\(after\s+([^)\s][^)]{0,80})\)/gi)].flatMap((x) => x[1].split(/[\s,]+/).map((s) => s.replace(/^#/, '')).filter(Boolean));
      const clean = text.replace(/\(after\s+[^)\s][^)]{0,80}\)/gi, '').trim();
      const [title, ...rest] = clean.split(/\s*:\s+|\s+[—–-]\s+/);
      return { title: title.slice(0, 160), description: [rest.join(': '), header.join(' ')].filter(Boolean).join('\n'), deps };
    });
  }
  const first = String(brief).trim().split('\n')[0];
  return [{ title: first.slice(0, 160), description: String(brief).trim() }];
}

/** JSON schema the lead agent fills in when a model plans the work. */
export const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    tasks: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          type: { type: 'string', enum: TASK_TYPES },
          complexity: { type: 'string', enum: COMPLEXITY },
          files: { type: 'array', items: { type: 'string' } },
          acceptance: { type: 'array', items: { type: 'string' } },
          deps: { type: 'array', items: { type: 'string' } },
          specFirst: { type: 'boolean' },
        },
        required: ['id', 'title', 'description', 'type', 'complexity', 'files', 'acceptance', 'deps'],
      },
    },
    questions: { type: 'array', items: { type: 'string' } },
  },
  required: ['tasks'],
};

/** Prompt for the lead agent to plan a brief. */
export function planningPrompt(brief, profile, fileList) {
  const files = fileList.slice(0, 400).join('\n');
  return `Plan this work for a team of coding agents.

Goal:
${brief}

Project files (first ${Math.min(fileList.length, 400)} of ${fileList.length}):
${files}

Return a plan as JSON matching the schema: 1 to 12 tasks, each with a short title, a description of what done looks like,
type, complexity (small, medium or large), the files most likely to change (real paths from the list, or new paths),
acceptance criteria, and ids of tasks it depends on. Tasks that do not depend on each other run in parallel in separate
copies of the repo, so avoid giving two parallel tasks the same files. If the goal is ambiguous in a way that would change
the plan, put one precise question in "questions". Do not ask questions you can answer from the files.`;
}

/** Read the plan a model returned (structured output or JSON in text). */
export function parseModelPlan(result) {
  let data = result?.structured;
  if (!data && result?.text) data = extractJSON(result.text);
  if (!data || !Array.isArray(data.tasks) || !data.tasks.length) {
    throw new SigilError('PLAN_INVALID', 'The planner did not return a usable plan.', { text: result?.text?.slice(0, 2000) });
  }
  return { tasks: data.tasks, questions: Array.isArray(data.questions) ? data.questions.map(String) : [] };
}

/** Pull the last JSON object out of free text (fenced or bare). */
export function extractJSON(text) {
  if (!text) return null;
  const fenced = [...String(text).matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  for (const candidate of fenced.reverse()) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* try next */
    }
  }
  const s = String(text);
  for (let end = s.lastIndexOf('}'); end > 0; end = s.lastIndexOf('}', end - 1)) {
    let depth = 0;
    for (let i = end; i >= 0; i--) {
      if (s[i] === '}') depth++;
      else if (s[i] === '{') depth--;
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(i, end + 1));
        } catch {
          break;
        }
      }
    }
  }
  return null;
}
