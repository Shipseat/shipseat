// Task and report files exchanged with the worker. Both are validated; unknown keys are rejected.
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const strList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string');
const extra = (o, allowed) => Object.keys(o).filter((k) => !allowed.includes(k)).map((k) => `unknown field ${k}`);

/**
 * Task file: { item, branch, attempt, constraints }.
 * @returns {string[]} errors; empty = valid
 */
export function validateTask(t) {
  if (!isObj(t)) return ['task must be an object'];
  const e = extra(t, ['item', 'branch', 'attempt', 'constraints']);
  if (!isObj(t.item) || !t.item.id) e.push('item.id required');
  if (typeof t.branch !== 'string' || !t.branch) e.push('branch required');
  if (!Number.isInteger(t.attempt) || t.attempt < 1) e.push('attempt must be a positive integer');
  if (!isObj(t.constraints)) e.push('constraints must be an object');
  return e;
}

/**
 * Worker report: { outcome: "done"|"failed", summary, filesChanged[], attemptNotes[] }.
 * @returns {string[]} errors; empty = valid
 */
export function validateReport(r) {
  if (!isObj(r)) return ['report must be an object'];
  const e = extra(r, ['outcome', 'summary', 'filesChanged', 'attemptNotes']);
  if (!['done', 'failed'].includes(r.outcome)) e.push('outcome must be done or failed');
  if (typeof r.summary !== 'string' || !r.summary) e.push('summary must be a non-empty string');
  if (!strList(r.filesChanged)) e.push('filesChanged must be a list of strings');
  if (!strList(r.attemptNotes)) e.push('attemptNotes must be a list of strings');
  return e;
}
