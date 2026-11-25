// Build one observation from the providers. The change port gives reviews and labels;
// the observer gives what the port cannot: check status, file list, mergeability.
import { CHECKS } from './decide.mjs';

/**
 * @param {string} id change id
 * @param {{changeReview: object, observer: object}} providers
 * @returns {Promise<object>} observation for decide()
 */
export async function observe(id, { changeReview, observer }) {
  const change = await changeReview.getChange(id);
  const sig = await observer.getSignals(String(id), change);
  if (!CHECKS.includes(sig?.checks)) throw new Error(`observer returned checks=${sig?.checks} for change ${id}, expected one of ${CHECKS.join(', ')}`);
  return {
    id: String(id),
    headSha: change.headSha,
    base: change.base,
    changeState: change.state,
    draft: Boolean(change.draft),
    labels: [...(change.labels ?? [])],
    reviews: (change.reviews ?? change.currentReviews ?? []).map((r) => ({ sha: r.sha, decision: r.verdict, by: r.reviewer })),
    checks: sig.checks,
    mergeable: sig.mergeable,
    files: sig.files,
    workItemId: sig.workItemId,
    canMerge: typeof changeReview.merge === 'function',
  };
}

/**
 * Scripted observer for tests and the example: signals are set by hand, nothing is measured.
 * Real deployments supply an observer that reads their CI and file list.
 */
export class ScriptedObserver {
  #signals = new Map();
  #defaults;
  constructor(defaults = {}) { this.#defaults = { checks: 'pending', files: [], mergeable: true, ...defaults }; }
  /** Set or change the signals for one change. */
  set(id, patch) { this.#signals.set(String(id), { ...this.#defaults, ...this.#signals.get(String(id)), ...patch }); }
  async getSignals(id) { return structuredClone(this.#signals.get(String(id)) ?? this.#defaults); }
  /** Returns every tracked change id; the label is ignored here. */
  async listChanges() { return [...this.#signals.keys()]; }
}
