import { SigilError } from '../util/errors.js';

/**
 * Validate a task graph: unique ids, known dependencies, no cycles.
 * @param {{ id: string, deps?: string[] }[]} tasks
 */
export function validateGraph(tasks) {
  const ids = new Set();
  for (const t of tasks) {
    if (ids.has(t.id)) throw new SigilError('PLAN_INVALID', `Duplicate task id ${t.id}`);
    ids.add(t.id);
  }
  for (const t of tasks) {
    for (const d of t.deps || []) {
      if (d === t.id) throw new SigilError('PLAN_INVALID', `Task ${t.id} depends on itself`);
      if (!ids.has(d)) throw new SigilError('PLAN_INVALID', `Task ${t.id} depends on unknown task ${d}`);
    }
  }
  const cycle = findCycle(tasks);
  if (cycle) throw new SigilError('PLAN_CYCLE', `Tasks depend on each other in a loop: ${cycle.join(' → ')}`, { cycle });
  return true;
}

/** Return one dependency cycle as a list of ids, or null. */
export function findCycle(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map();
  const stack = [];
  const visit = (id) => {
    state.set(id, 1);
    stack.push(id);
    for (const d of byId.get(id)?.deps || []) {
      if (state.get(d) === 1) return [...stack.slice(stack.indexOf(d)), d];
      if (!state.get(d)) {
        const c = visit(d);
        if (c) return c;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const t of tasks) {
    if (!state.get(t.id)) {
      const c = visit(t.id);
      if (c) return c;
    }
  }
  return null;
}

/** Tasks grouped into waves that can run in parallel, in dependency order. */
export function waves(tasks) {
  validateGraph(tasks);
  const remaining = new Map(tasks.map((t) => [t.id, new Set(t.deps || [])]));
  const out = [];
  while (remaining.size) {
    const ready = [...remaining.entries()].filter(([, deps]) => deps.size === 0).map(([id]) => id);
    out.push(ready);
    for (const id of ready) remaining.delete(id);
    for (const deps of remaining.values()) for (const id of ready) deps.delete(id);
  }
  return out;
}

/** Flat topological order. */
export function topoOrder(tasks) {
  return waves(tasks).flat();
}

/** True when `from` depends on `to`, directly or through other tasks. */
export function reaches(tasks, from, to) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const seen = new Set();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop();
    for (const d of byId.get(id)?.deps || []) {
      if (d === to) return true;
      if (!seen.has(d)) {
        seen.add(d);
        stack.push(d);
      }
    }
  }
  return false;
}
