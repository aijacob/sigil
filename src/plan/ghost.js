import { importGraph, dependentsOf, isTestFile } from '../analysis/imports.js';
import { walkFiles } from '../util/fs.js';
import { waves } from './graph.js';
import { estimatePlan } from './estimate.js';
import { RISK_CATEGORIES } from './risk.js';

/**
 * Ghost run: predicts what a plan will touch and what could break,
 * without running any agent or writing any file.
 */
const isDocFile = (f) => /\.(md|mdx|rst|adoc|txt)$/i.test(f) || /(^|\/)docs?\//i.test(f);

export function ghostRun(root, run, cfg) {
  const files = walkFiles(root);
  const graph = importGraph(root, files);
  const wavesList = waves(run.plan.tasks);
  const estimate = estimatePlan(root, run.plan, cfg, wavesList);
  const tasks = run.plan.tasks.map((t) => {
    const existing = t.files.filter((f) => !t.newFiles?.includes(f));
    // A docs task reads the code it documents; only doc files are expected to change.
    const willChange = t.type === 'docs' ? existing.filter(isDocFile) : existing;
    const willRead = t.type === 'docs' ? existing.filter((f) => !isDocFile(f)) : [];
    const dependents = dependentsOf(graph, willChange, 2);
    return {
      id: t.id,
      title: t.title,
      type: t.type,
      complexity: t.complexity,
      model: estimate.perTask[t.id]?.model,
      willChange,
      willRead,
      willCreate: t.newFiles || [],
      mayBreak: dependents.filter((f) => !isTestFile(f)).slice(0, 15),
      testsToWatch: dependents.filter(isTestFile).slice(0, 15),
      risks: t.risks.map((r) => RISK_CATEGORIES[r]?.label || r),
      needsApproval: t.needsApproval,
      cost: estimate.perTask[t.id],
    };
  });
  return {
    runId: run.id,
    waves: wavesList,
    conflictsAvoided: run.plan.conflicts || [],
    tasks,
    estimate,
    approvalsNeeded: tasks.filter((t) => t.needsApproval.length).map((t) => ({ id: t.id, categories: t.needsApproval })),
  };
}
