// Persistent pool state and the spend accrual. Pure functions; storage is the statusStore port.
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_OPS = 200;

/** @returns {number} epoch ms from a Date, number or ISO string */
export function toMs(t) {
  const ms = t instanceof Date ? t.getTime() : typeof t === 'string' ? Date.parse(t) : t;
  if (!Number.isFinite(ms)) throw new Error(`bad time value ${String(t)}`);
  return ms;
}
export const iso = (ms) => new Date(ms).toISOString();
export const utcDay = (ms) => iso(ms).slice(0, 10);
export const startOfNextDay = (ms) => Math.floor(ms / DAY_MS) * DAY_MS + DAY_MS;

/** A fresh state document. */
export function emptyState() {
  return { opSeq: 0, runners: {}, lastScaleUpAt: null, lastScaleDownAt: null, replacements: [], ops: {}, spend: { day: null, units: 0, at: null, runners: 0, notifiedDay: null } };
}

/** Fill missing fields of a stored state. Never mutates the input. */
export function normalizeState(value) {
  const base = emptyState();
  const s = { ...base, ...structuredClone(value ?? {}) };
  s.spend = { ...base.spend, ...s.spend };
  return s;
}

/**
 * Bring the running-cost record up to `nowMs`: cost grows by cost * hours * runners since `spend.at`,
 * and resets when the UTC day changes. Returns a new spend object.
 */
export function accrue(spend, nowMs, costPerRunnerHour) {
  const day = utcDay(nowMs);
  let s = { ...spend };
  if (s.day !== day) s = { day, units: 0, at: iso(Math.floor(nowMs / DAY_MS) * DAY_MS), runners: s.runners, notifiedDay: null };
  const hours = Math.max(0, nowMs - Date.parse(s.at)) / HOUR_MS;
  return { ...s, units: s.units + hours * s.runners * costPerRunnerHour, at: iso(nowMs) };
}

/** Projected cost for the UTC day if `count` runners stay up until midnight. */
export function projectDay(spend, nowMs, count, costPerRunnerHour) {
  return spend.units + costPerRunnerHour * ((startOfNextDay(nowMs) - nowMs) / HOUR_MS) * count;
}

/** Keep only the newest MAX_OPS operation records. */
export function pruneOps(ops) {
  const keys = Object.keys(ops);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_OPS))) delete ops[k];
}

export const recentReplacements = (state, nowMs) => state.replacements.filter((t) => nowMs - Date.parse(t) < HOUR_MS);
