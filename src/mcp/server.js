import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { repoRoot } from '../core/git.js';
import { loadRun, listRuns, latestRunId, briefTitle } from '../core/state.js';
import { loadConfig } from '../core/config.js';
import { planRun } from '../run/engine.js';
import { ghostRun } from '../plan/ghost.js';
import { explainRun } from '../run/operations.js';
import { searchMemory, addMemory } from '../memory/store.js';
import { searchDecisions } from '../memory/decisions.js';
import { spendReport } from '../core/ledger.js';
import { listRecipes, getRecipe, renderRecipe } from '../extend/recipes.js';
import { readText } from '../util/fs.js';
import { receiptPaths } from '../verify/receipts.js';
import { assertId } from '../util/ids.js';
import { usd } from '../util/tokens.js';
import { BIN_PATH, VERSION } from '../version.js';
import { doctor } from '../core/doctor.js';

/**
 * MCP server (stdio). Lets Claude Code, Codex or any MCP client plan
 * runs, start approved runs, and read status, receipts and memory.
 * Approving and merging are deliberately not exposed: those decisions
 * belong to a person, through the CLI or the console.
 */
const TOOLS = [
  { name: 'sigil_plan', description: 'Plan a sigil run for a coding goal. Returns the task plan, predicted files, risks and a cost estimate. Nothing runs until a person approves it.', inputSchema: { type: 'object', properties: { brief: { type: 'string', description: 'The goal in plain English, or a list of tasks' }, budgetUsd: { type: 'number' }, tournament: { type: 'integer', minimum: 2, maximum: 4 }, specFirst: { type: 'boolean' } }, required: ['brief'] } },
  { name: 'sigil_recipe', description: 'Plan a run from a built-in or project recipe such as perf-sweep, fix-bug or upgrade-dependency.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, params: { type: 'object', additionalProperties: { type: 'string' } } }, required: ['name'] } },
  { name: 'sigil_recipes', description: 'List available recipes.', inputSchema: { type: 'object', properties: {} } },
  { name: 'sigil_start', description: 'Start executing a run that a person has already approved (or that was planned in auto mode). Runs in the background.', inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'] } },
  { name: 'sigil_status', description: 'Status of a run (or the latest run): tasks, cost, approvals waiting, questions from stuck agents.', inputSchema: { type: 'object', properties: { runId: { type: 'string' } } } },
  { name: 'sigil_runs', description: 'List recent runs.', inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } } },
  { name: 'sigil_explain', description: 'Plain-English account of what a run did and why.', inputSchema: { type: 'object', properties: { runId: { type: 'string' } } } },
  { name: 'sigil_receipt', description: 'The receipt for a run or one task: diff, checks, review, claim check and cost.', inputSchema: { type: 'object', properties: { runId: { type: 'string' }, taskId: { type: 'string' } } } },
  { name: 'sigil_memory_search', description: 'Search project memory (facts, lessons, conventions).', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'sigil_memory_add', description: 'Save a lesson or fact about this project to memory (marked as written by an agent).', inputSchema: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['fact', 'lesson', 'convention'] } }, required: ['text'] } },
  { name: 'sigil_decisions_search', description: 'Search the decision log for why something was done.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'sigil_spend', description: 'Spend report: total, by run, by task type and by model.', inputSchema: { type: 'object', properties: {} } },
  { name: 'sigil_doctor', description: 'Health check of the sigil setup in this project.', inputSchema: { type: 'object', properties: {} } },
];

function statusText(run) {
  const lines = [`Run ${run.id}: ${run.status}${run.approved ? '' : ' (waiting for a person to approve)'} · cost ${usd(run.totals?.costUsd)} of ${run.budget?.perRunUsd != null ? usd(run.budget.perRunUsd) : 'no budget'}`];
  for (const t of run.plan.tasks) {
    const st = run.tasks[t.id];
    lines.push(`- ${t.id} ${t.title}: ${st.status}${st.reviewScore != null ? ` · review ${st.reviewScore}/10` : ''}${st.note ? ` · ${st.note}` : ''}${st.question ? `\n  question: ${st.question}` : ''}`);
  }
  return lines.join('\n');
}

function ghostText(root, run) {
  const g = ghostRun(root, run, loadConfig(root));
  const lines = [`Planned run ${run.id} (${run.plan.tasks.length} tasks, estimate ${usd(g.estimate.expected)}, range ${usd(g.estimate.low)} to ${usd(g.estimate.high)}).`];
  for (const t of g.tasks) {
    lines.push(`- ${t.id} ${t.title} [${t.type}, ${t.complexity}, ${t.model}] changes: ${t.willChange.join(', ') || 'new files only'}${t.willCreate.length ? `; creates: ${t.willCreate.join(', ')}` : ''}${t.risks.length ? `; risks: ${t.risks.join(', ')}` : ''}`);
  }
  if (g.approvalsNeeded.length) lines.push(`Needs explicit approval: ${g.approvalsNeeded.map((a) => `${a.id} (${a.categories.join(', ')})`).join('; ')}`);
  lines.push(run.approved ? 'This run is pre-approved (auto mode). Start it with sigil_start.' : `A person must approve it first: sigil approve ${run.id} (or in the sigil console).`);
  return lines.join('\n');
}

export async function callTool(root, name, args = {}) {
  switch (name) {
    case 'sigil_plan': {
      const run = await planRun(root, { brief: String(args.brief || ''), budgetUsd: args.budgetUsd ?? null, tournament: args.tournament, specFirst: args.specFirst, source: 'mcp' });
      return ghostText(root, run);
    }
    case 'sigil_recipe': {
      const r = renderRecipe(getRecipe(root, String(args.name)), args.params || {});
      const run = await planRun(root, { brief: r.brief, tasks: r.tasks, planner: 'text', source: `mcp:recipe:${args.name}` });
      return ghostText(root, run);
    }
    case 'sigil_recipes':
      return listRecipes(root).map((r) => `- ${r.name} (${r.origin}): ${r.description}${Object.keys(r.params || {}).length ? ` · params: ${Object.keys(r.params).join(', ')}` : ''}`).join('\n') || 'No recipes.';
    case 'sigil_start': {
      const id = assertId(args.runId, 'run id');
      const run = loadRun(root, id);
      if (!run.approved) return `Run ${id} is not approved yet. A person must approve it with: sigil approve ${id}`;
      const child = spawn(process.execPath, [BIN_PATH, 'run', id, '--quiet'], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      return `Started run ${id} in the background. Check progress with sigil_status.`;
    }
    case 'sigil_status': {
      const id = args.runId ? assertId(args.runId, 'run id') : latestRunId(root);
      if (!id) return 'No runs yet.';
      return statusText(loadRun(root, id));
    }
    case 'sigil_runs':
      return listRuns(root).slice(0, Math.min(args.limit || 10, 50)).map((r) => `- ${r.id} ${r.status} · ${r.plan.tasks.length} tasks · ${usd(r.totals?.costUsd)} · ${briefTitle(r.brief).slice(0, 80)}`).join('\n') || 'No runs yet.';
    case 'sigil_explain': {
      const id = args.runId ? assertId(args.runId, 'run id') : latestRunId(root);
      return id ? explainRun(root, id) : 'No runs yet.';
    }
    case 'sigil_receipt': {
      const id = args.runId ? assertId(args.runId, 'run id') : latestRunId(root);
      if (!id) return 'No runs yet.';
      const name = args.taskId ? assertId(args.taskId, 'task id') : 'run';
      return readText(receiptPaths(root, id, name).md, `No receipt ${name} for run ${id} yet.`).slice(0, 80_000);
    }
    case 'sigil_memory_search':
      return searchMemory(root, String(args.query || ''), { limit: 10 }).map((m) => `- [${m.id}] (${m.source}) ${m.text}`).join('\n') || 'Nothing found.';
    case 'sigil_memory_add': {
      const r = addMemory(root, { text: String(args.text || ''), kind: args.kind, source: 'agent' }, loadConfig(root));
      return `${r.action}: ${r.entry.id}`;
    }
    case 'sigil_decisions_search':
      return searchDecisions(root, String(args.query || '')).map((d) => `- ${d.ts.slice(0, 10)} ${d.decision} (why: ${d.why})`).join('\n') || 'Nothing found.';
    case 'sigil_spend': {
      const r = spendReport(root);
      return [`Total: ${usd(r.total)} over ${r.calls} calls`, ...Object.entries(r.byMonth).map(([m, v]) => `- ${m}: ${usd(v.costUsd)}`)].join('\n');
    }
    case 'sigil_doctor': {
      const d = doctor(root);
      return d.items.map((i) => `${i.status.toUpperCase()} ${i.name}: ${i.detail}${i.fix && i.status !== 'ok' ? ` (fix: ${i.fix})` : ''}`).join('\n');
    }
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

/** Run the stdio MCP server until stdin closes. */
export function startMcpServer(cwd = process.cwd()) {
  const root = repoRoot(cwd) || cwd;
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const { id, method, params } = msg;
    if (id === undefined || id === null) return; // notification
    try {
      if (method === 'initialize') {
        send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'sigil', version: VERSION } } });
      } else if (method === 'ping') {
        send({ jsonrpc: '2.0', id, result: {} });
      } else if (method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      } else if (method === 'tools/call') {
        try {
          const text = await callTool(root, params?.name, params?.arguments || {});
          send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
        } catch (err) {
          send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true } });
        }
      } else {
        send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
    } catch (err) {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: err.message } });
    }
  });
  return new Promise((resolve) => rl.on('close', resolve));
}
