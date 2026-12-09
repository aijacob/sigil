import { canonicalJSON } from '../util/hash.js';

const FILE_CHANGE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const WRITE_TOOLS = new Set([...FILE_CHANGE_TOOLS, 'Bash']);

/**
 * Detects an agent going round in circles: repeating the same tool call,
 * reading without ever changing anything, or running past its turn limit.
 * When it trips, sigil stops the agent and asks the person one question
 * instead of letting it burn tokens.
 */
export class LoopGuard {
  constructor({ windowSize = 8, maxRepeats = 3, maxIdleTurns = 12, maxTurns = 60, readOnlyTask = false } = {}) {
    this.windowSize = windowSize;
    this.maxRepeats = maxRepeats;
    this.maxIdle = maxIdleTurns;
    this.maxTurns = maxTurns;
    this.readOnlyTask = readOnlyTask;
    this.recent = [];
    this.idle = 0;
    this.toolCalls = 0;
    this.tripped = null;
  }

  /**
   * Feed an event. Returns a trip reason the first time a limit is hit.
   * @param {{ kind: string, name?: string, input?: object }} ev
   * @returns {string|null}
   */
  feed(ev) {
    if (this.tripped || ev.kind !== 'tool') return null;
    this.toolCalls++;
    if (FILE_CHANGE_TOOLS.has(ev.name)) {
      // A real change is progress: repeating "run tests, edit, run tests" is not a loop.
      this.recent = [];
      this.idle = 0;
      if (this.toolCalls >= this.maxTurns) return (this.tripped = `reached the limit of ${this.maxTurns} actions for one task`);
      return null;
    }
    const sig = `${ev.name}:${canonicalJSON(ev.input || {})}`;
    this.recent.push(sig);
    if (this.recent.length > this.windowSize) this.recent.shift();
    const repeats = this.recent.filter((s) => s === sig).length;
    if (repeats >= this.maxRepeats) {
      return (this.tripped = `repeated the same ${ev.name} call ${repeats} times in its last ${this.recent.length} actions`);
    }
    if (WRITE_TOOLS.has(ev.name)) this.idle = 0;
    else this.idle++;
    if (!this.readOnlyTask && this.idle >= this.maxIdle) {
      return (this.tripped = `made ${this.idle} actions in a row without changing anything`);
    }
    if (this.toolCalls >= this.maxTurns) {
      return (this.tripped = `reached the limit of ${this.maxTurns} actions for one task`);
    }
    return null;
  }
}
