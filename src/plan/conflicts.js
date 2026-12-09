import { reaches } from './graph.js';

/**
 * Predict which parallel tasks would edit the same files, and sequence
 * them by adding a dependency, so worktrees merge cleanly.
 * Tasks already ordered by dependencies are left alone.
 * @param {{ id: string, deps?: string[], files?: string[] }[]} tasks
 * @returns {{ tasks: object[], conflicts: { a: string, b: string, files: string[] }[] }}
 */
export function sequenceConflicts(tasks) {
  const out = tasks.map((t) => ({ ...t, deps: [...(t.deps || [])] }));
  const conflicts = [];
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      const a = out[i];
      const b = out[j];
      const shared = (a.files || []).filter((f) => (b.files || []).includes(f));
      if (!shared.length) continue;
      if (reaches(out, a.id, b.id) || reaches(out, b.id, a.id)) continue;
      b.deps.push(a.id);
      conflicts.push({ a: a.id, b: b.id, files: shared });
    }
  }
  return { tasks: out, conflicts };
}
