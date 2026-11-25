// Demand: what the CI system says it needs. Injected as getDemand(); a JSON file adapter is bundled.
import { readFileSync } from 'node:fs';

export const RUNNER_STATES = ['idle', 'busy', 'draining', 'unhealthy'];
const ID = /^[A-Za-z0-9._:@-]{1,64}$/;
const count = (v) => Number.isInteger(v) && v >= 0;
const seconds = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Returns a list of error strings for a demand object; empty = valid. */
export function demandErrors(d) {
  const e = [];
  if (!d || typeof d !== 'object' || Array.isArray(d)) return ['demand must be an object'];
  for (const k of ['queued', 'running', 'idle']) if (!count(d[k])) e.push(`${k} must be an integer >= 0`);
  if (!Array.isArray(d.runners)) return [...e, 'runners must be an array'];
  const seen = new Set();
  d.runners.forEach((r, i) => {
    const at = `runners[${i}]`;
    if (typeof r?.id !== 'string' || !ID.test(r.id)) e.push(`${at}.id must be 1-64 chars: letters, digits, . _ : @ -`);
    else if (seen.has(r.id)) e.push(`${at}.id ${r.id} is duplicated`);
    else seen.add(r.id);
    if (!RUNNER_STATES.includes(r?.state)) e.push(`${at}.state must be one of ${RUNNER_STATES.join(',')}`);
    if (!seconds(r?.ageSeconds)) e.push(`${at}.ageSeconds must be a number >= 0`);
    if (!seconds(r?.idleSeconds)) e.push(`${at}.idleSeconds must be a number >= 0`);
  });
  return e;
}

/** Throws one Error naming `where` and every problem. Returns the demand when valid. */
export function assertDemand(d, where = 'demand') {
  const errors = demandErrors(d);
  if (errors.length) throw new Error(`${where}: ${errors.join('; ')}`);
  return d;
}

/**
 * A getDemand() that reads a JSON file on every call.
 * @param {string} file
 * @returns {() => Promise<object>}
 */
export function fileDemandSource(file) {
  return async () => {
    let doc;
    try { doc = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`cannot read demand file ${file}: ${err.message}`); }
    return assertDemand(doc, `demand file ${file}`);
  };
}
