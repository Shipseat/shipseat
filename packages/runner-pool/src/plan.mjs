// The scaling decision. A pure function: same inputs, same plan. Nothing here touches a provider or a clock.
import { toMs, normalizeState, accrue, projectDay, recentReplacements } from './state.mjs';

const ACTIVE = new Set(['idle', 'busy', 'pending']);

/**
 * Merge what the CI system reports with what this pool recorded.
 * A runner we created that the CI system does not list yet is `pending` (counted, never scaled down);
 * once it stays unlisted past registrationTimeoutSeconds it is `unhealthy`. A draining runner that is no longer
 * listed has no job, so it can be destroyed.
 */
function mergeFleet(demand, state, config, nowMs) {
  const fleet = demand.runners.map((r) => {
    const draining = state.runners[r.id]?.draining && r.state !== 'unhealthy';
    const st = draining ? 'draining' : r.state;
    return { id: r.id, state: st, idleSeconds: r.state === 'busy' ? 0 : r.idleSeconds };
  });
  const listed = new Set(demand.runners.map((r) => r.id));
  for (const [id, rec] of Object.entries(state.runners)) {
    if (listed.has(id)) continue;
    const age = rec.createdAt ? Math.max(1, (nowMs - Date.parse(rec.createdAt)) / 1000) : config.registrationTimeoutSeconds + 1;
    if (rec.draining) fleet.push({ id, state: 'draining', idleSeconds: age });
    else fleet.push({ id, state: age > config.registrationTimeoutSeconds ? 'unhealthy' : 'pending', idleSeconds: 0 });
  }
  return fleet.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * Decide what to do. Hard limits (minRunners, maxRunners, maxSpendPerDay) always win over demand.
 * @param {object} demand `{ queued, running, idle, runners: [{ id, state, ageSeconds, idleSeconds }] }`
 * @param {object} state persisted pool state (see state.mjs)
 * @param {object} config resolved config
 * @param {Date|number|string} now
 * @returns {{ basis: number, fleet: number, desired: number, actions: object[], reasons: {code: string, message: string}[] }}
 */
export function planPool(demand, state, config, now) {
  const nowMs = toMs(now);
  const st = normalizeState(state);
  const spend = accrue(st.spend, nowMs, config.costPerRunnerHour);
  const fleet = mergeFleet(demand, st, config, nowMs);
  const basis = st.opSeq;
  const actions = [];
  const reasons = [];
  const why = (code, message) => reasons.push({ code, message });
  let n = 0;
  const key = (type) => `${basis}:${type}:${n++}`;
  const name = () => `${config.namePrefix}-${basis}-${n++}`;

  // 1. A draining runner with no job is destroyed. A busy one is never touched.
  const gone = fleet.filter((r) => r.state === 'draining' && r.idleSeconds > 0);
  for (const r of gone) actions.push({ type: 'destroy', id: r.id, key: key('destroy') });

  // 2. Unhealthy runners are replaced, up to the hourly cap.
  const unhealthy = fleet.filter((r) => r.state === 'unhealthy');
  const allowed = Math.max(0, config.maxReplacementsPerHour - recentReplacements(st, nowMs).length);
  for (const r of unhealthy.slice(0, allowed)) actions.push({ type: 'replace', id: r.id, name: name(), key: key('replace') });
  if (unhealthy.length > allowed) why('replacement-cap', `${unhealthy.length - allowed} unhealthy runner(s) left in place: ${config.maxReplacementsPerHour} replacements per hour already used`);
  const replaced = Math.min(unhealthy.length, allowed);

  const live = fleet.filter((r) => ACTIVE.has(r.state)).length;
  const active = live + replaced;
  const afterCount = fleet.length - gone.length;

  // 3. Scale up: to the minimum, or for a queue. Both bounded by maxRunners and the spend cap.
  const absorb = fleet.filter((r) => r.state === 'idle' || r.state === 'pending').length;
  let byQueue = 0;
  if (demand.queued > config.scaleUpQueueThreshold) {
    const wanted = Math.min(Math.ceil(demand.queued / config.jobsPerRunner) - absorb, config.maxStepUp);
    if (wanted > 0 && st.lastScaleUpAt && nowMs - Date.parse(st.lastScaleUpAt) < config.scaleUpCooldownSeconds * 1000) why('scale-up-cooldown', `scale-up wanted ${wanted}, last scale-up was inside ${config.scaleUpCooldownSeconds}s`);
    else byQueue = Math.max(0, wanted);
  }
  // An unhealthy runner left in place still counts toward the minimum, so a crash loop cannot bypass the replacement cap.
  let add = Math.max(config.minRunners - live - unhealthy.length, byQueue, 0);
  const room = Math.max(0, config.maxRunners - afterCount);
  if (add > room) { why('max-runners', `wanted ${add} more, maxRunners ${config.maxRunners} allows ${room}`); add = room; }
  const fits = (k) => projectDay(spend, nowMs, afterCount + k, config.costPerRunnerHour) <= config.maxSpendPerDay;
  let affordable = add;
  while (affordable > 0 && !fits(affordable)) affordable -= 1;
  if (affordable < add) { why('spend-cap', `maxSpendPerDay ${config.maxSpendPerDay} allows ${affordable} of ${add} new runner(s)`); add = affordable; }
  if (add > 0) actions.push({ type: 'provision', n: add, names: Array.from({ length: add }, name), key: key('provision') });

  // 4. Scale down: only long-idle runners, never below the minimum, never while work is queued.
  let drained = 0;
  if (demand.queued === 0 && add === 0) {
    const candidates = fleet.filter((r) => r.state === 'idle' && r.idleSeconds > config.idleSeconds).sort((a, b) => b.idleSeconds - a.idleSeconds || (a.id < b.id ? -1 : 1));
    const take = Math.min(candidates.length, Math.max(0, active - config.minRunners));
    const last = Math.max(st.lastScaleUpAt ? Date.parse(st.lastScaleUpAt) : 0, st.lastScaleDownAt ? Date.parse(st.lastScaleDownAt) : 0);
    if (take > 0 && last && nowMs - last < config.scaleDownCooldownSeconds * 1000) why('scale-down-cooldown', `scale-down wanted ${take}, last scale action was inside ${config.scaleDownCooldownSeconds}s`);
    else for (const r of candidates.slice(0, take)) { actions.push({ type: 'drain', id: r.id, key: key('drain') }); drained += 1; }
  }

  return { basis, fleet: fleet.length, desired: active + add - drained, actions, reasons };
}
