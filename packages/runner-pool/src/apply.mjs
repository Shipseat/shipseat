// Execution: runs a plan through the compute port. State is claimed first (revision-checked), then each
// step is recorded as it finishes, so a crash or a failed step never leaves the record claiming more than is true.
import { existsSync } from 'node:fs';
import { isProviderError } from '@shipseat/hub';
import { planPool } from './plan.mjs';
import { assertDemand } from './demand.mjs';
import { toMs, iso, utcDay, normalizeState, accrue, pruneOps, recentReplacements } from './state.mjs';

class StaleState extends Error {}
const isStale = (e) => isProviderError(e, 'stale') || isProviderError(e, 'conflict');

/**
 * Read the pool state from the statusStore.
 * @returns {Promise<{state: object, version: number}>} version 0 means nothing stored yet
 */
export async function loadState(statusStore, stateKey) {
  const entry = await statusStore.get(stateKey);
  return { state: normalizeState(entry?.value), version: entry?.version ?? 0 };
}

function timed(fn, seconds, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`${what} timed out after ${seconds}s`), { timedOut: true })), seconds * 1000);
  });
  return Promise.race([Promise.resolve().then(fn), limit]).finally(() => clearTimeout(timer));
}

/** The operation keys one action records in state. */
function opKeys(a) {
  if (a.type === 'provision') return a.names.map((n) => `${a.key}:${n}`);
  if (a.type === 'replace') return [`${a.key}:destroy`, `${a.key}:${a.name}`];
  return [a.key];
}

/** Log a plan: one line for the summary, one per action, one per reason. */
export function logPlan(log, plan) {
  log.info('runner-pool.plan', `desired ${plan.desired}, fleet ${plan.fleet}, ${plan.actions.length} action(s)`, { desired: plan.desired, fleet: plan.fleet, actions: plan.actions.length });
  for (const a of plan.actions) log.info('runner-pool.plan.action', `${a.type} ${a.id ?? a.names?.join(',') ?? ''}`.trim(), { type: a.type, key: a.key });
  for (const r of plan.reasons) log[r.code === 'spend-cap' ? 'debug' : 'info']('runner-pool.plan.reason', r.message, { code: r.code });
}

/**
 * Execute a plan. Stops with `stopped: 'stale'` when the state moved since the plan was made
 * (another applier, or this plan already applied); nothing is touched in that case.
 * @param {object} p
 * @param {object} p.plan result of planPool (or a manual drain plan)
 * @param {object} p.config resolved config
 * @param {object} p.compute `compute` port
 * @param {object} p.statusStore `statusStore` port
 * @param {object} [p.demand] the demand the plan was made from; used to refuse destroying a busy runner
 * @param {(id: string) => Promise<void>} [p.drainRunner] tells the CI side to stop giving the runner jobs
 * @param {() => number|Date} [p.now]
 * @param {object} p.log
 * @returns {Promise<{done: string[], failed: {key: string, error: string}[], stopped: string|null}>}
 */
export async function executePlan({ plan, config, compute, statusStore, demand, drainRunner = async () => {}, now = () => Date.now(), log }) {
  const result = { done: [], failed: [], stopped: null };
  if (!plan.actions.length) return result;
  const nowMs = toMs(now());
  const at = iso(nowMs);
  const { state, version: loaded } = await loadState(statusStore, config.stateKey);
  let version = loaded;
  const stale = (why) => { result.stopped = 'stale'; log.error('runner-pool.apply.stale', why, { stateKey: config.stateKey }); return result; };
  if (state.opSeq !== plan.basis) return stale(`state ${config.stateKey} moved since the plan was made (plan basis ${plan.basis}, state ${state.opSeq}); nothing applied`);

  const busy = new Set((demand?.runners ?? []).filter((r) => r.state === 'busy').map((r) => r.id));
  let fleet = plan.fleet;
  const save = async () => {
    try { ({ version } = await statusStore.put(config.stateKey, state, { expectedVersion: version })); } catch (err) {
      throw isStale(err) ? new StaleState(`state ${config.stateKey} changed during apply`) : err;
    }
  };

  // Claim: one revision-checked write before any machine is touched. The loser of a race stops here.
  state.opSeq += 1;
  state.spend = { ...accrue(state.spend, nowMs, config.costPerRunnerHour), runners: fleet };
  state.replacements = [...recentReplacements(state, nowMs), ...plan.actions.filter((a) => a.type === 'replace').map(() => at)];
  if (plan.actions.some((a) => a.type === 'provision')) state.lastScaleUpAt = at;
  if (plan.actions.some((a) => a.type === 'drain' && !a.manual)) state.lastScaleDownAt = at;
  for (const a of plan.actions) for (const k of opKeys(a)) state.ops[k] = { type: a.type, status: 'pending', at };
  pruneOps(state.ops);

  const step = async (opKey, type, extra, effect, onOk) => {
    const rec = state.ops[opKey];
    try {
      await log.action(`runner-pool.${type}`, effect, extra);
      onOk();
      state.ops[opKey] = { ...rec, status: 'done' };
      result.done.push(opKey);
    } catch (err) {
      if (err instanceof StaleState) throw err;
      state.ops[opKey] = { ...rec, status: err.timedOut ? 'unknown' : 'failed', error: String(err.message).slice(0, 200) };
      result.failed.push({ key: opKey, error: err.message });
    }
    await save();
  };
  const t = (fn, what) => timed(fn, config.actionTimeoutSeconds, what);
  const grew = (id) => { state.runners[id] = { id, createdAt: at, draining: false }; fleet += 1; state.spend.runners = fleet; };
  const shrank = (id) => { delete state.runners[id]; fleet -= 1; state.spend.runners = fleet; };

  const create = async (name) => {
    await t(() => compute.provision({ name, size: config.machine.size, image: config.machine.image, labels: config.labels }), `provision ${name}`);
    const h = await t(() => compute.health(name), `health ${name}`);
    if (h?.healthy) return;
    await compute.destroy(name).catch((err) => log.warn('runner-pool.cleanup.fail', `could not remove unhealthy new runner ${name}: ${err.message}`, { runner: name }));
    throw new Error(`runner ${name} was not healthy after provisioning; removed`);
  };
  const remove = (id) => {
    if (busy.has(id)) throw new Error(`refused: runner ${id} is busy, it must drain first`);
    return t(() => compute.destroy(id), `destroy ${id}`);
  };

  try {
    await save();
    for (const a of plan.actions) {
      if (a.type === 'provision') for (const name of a.names) await step(`${a.key}:${name}`, 'provision', { runner: name }, () => create(name), () => grew(name));
      else if (a.type === 'destroy') await step(a.key, 'destroy', { runner: a.id }, () => remove(a.id), () => shrank(a.id));
      else if (a.type === 'replace') {
        await step(`${a.key}:destroy`, 'destroy', { runner: a.id }, () => remove(a.id), () => shrank(a.id));
        if (state.ops[`${a.key}:destroy`].status === 'done') await step(`${a.key}:${a.name}`, 'provision', { runner: a.name }, () => create(a.name), () => grew(a.name));
        else {
          const skipped = { ...state.ops[`${a.key}:${a.name}`], status: 'failed', error: `not attempted: ${a.id} was not removed` };
          state.ops[`${a.key}:${a.name}`] = skipped;
          result.failed.push({ key: `${a.key}:${a.name}`, error: skipped.error });
          await save();
        }
      } else if (a.type === 'drain') {
        await step(a.key, 'drain', { runner: a.id }, async () => {
          const before = state.runners[a.id];
          state.runners[a.id] = { ...(before ?? { id: a.id, createdAt: null }), draining: true, drainedAt: at };
          await save();
          try { await t(() => drainRunner(a.id), `drain hook ${a.id}`); } catch (err) {
            if (before) state.runners[a.id] = before; else delete state.runners[a.id];
            await save();
            throw err;
          }
        }, () => {});
      } else throw new Error(`unknown action type ${a.type} (key ${a.key})`);
    }
  } catch (err) {
    if (!(err instanceof StaleState)) throw err;
    return stale(`${err.message}; machines created by the step in progress may be unrecorded, check the provider`);
  }
  log.info('runner-pool.apply.result', `${result.done.length} done, ${result.failed.length} failed`, { done: result.done.length, failed: result.failed.length });
  return result;
}

async function notifySpendCap({ plan, state, version, config, statusStore, notifier, nowMs, log }) {
  const reason = plan.reasons.find((r) => r.code === 'spend-cap');
  if (!reason) return;
  const spend = accrue(state.spend, nowMs, config.costPerRunnerHour);
  const day = utcDay(nowMs);
  if (spend.notifiedDay === day) { log.debug('runner-pool.spend-cap', `${reason.message} (already reported today)`, { day }); return; }
  try { await statusStore.put(config.stateKey, { ...state, spend: { ...spend, notifiedDay: day } }, { expectedVersion: version }); } catch (err) {
    if (isStale(err)) return;
    throw err;
  }
  log.warn('runner-pool.spend-cap', reason.message, { day });
  if (!notifier) return;
  await notifier.notify({ channel: config.notifyChannel, text: `runner-pool: ${reason.message}` })
    .catch((err) => log.warn('runner-pool.notify.fail', `spend-cap notification failed: ${err.message}`));
}

/**
 * Plan from current demand and state, then execute only when `execute` is true.
 * @param {object} p
 * @param {object} p.config resolved config
 * @param {() => Promise<object>} p.getDemand
 * @param {object} p.statusStore
 * @param {object} p.compute
 * @param {object} [p.notifier]
 * @param {(id: string) => Promise<void>} [p.drainRunner]
 * @param {boolean} [p.execute] false (default) changes nothing
 * @param {() => number|Date} [p.now]
 * @param {object} p.log
 * @returns {Promise<{plan: object, result: object|null, stopped: string|null}>}
 */
export async function runApply({ config, getDemand, statusStore, compute, notifier, drainRunner, execute = false, now = () => Date.now(), log }) {
  const nowMs = toMs(now());
  const demand = assertDemand(await getDemand(), 'demand');
  const { state, version } = await loadState(statusStore, config.stateKey);
  const plan = planPool(demand, state, config, nowMs);
  logPlan(log, plan);
  if (existsSync(config.stopFile)) {
    log.warn('runner-pool.stopped', `stop file ${config.stopFile} exists, no actions taken`, { stopFile: config.stopFile });
    return { plan, result: null, stopped: 'stop-file' };
  }
  if (!execute) {
    log.info('runner-pool.apply.dry-run', plan.actions.length ? `dry run: ${plan.actions.length} action(s) planned, nothing changed (add --execute)` : 'nothing to change');
    return { plan, result: null, stopped: null };
  }
  await notifySpendCap({ plan, state, version, config, statusStore, notifier, nowMs, log });
  if (!plan.actions.length) {
    log.info('runner-pool.apply.noop', 'nothing to change');
    return { plan, result: null, stopped: null };
  }
  const result = await executePlan({ plan, config, compute, statusStore, demand, drainRunner, now, log });
  return { plan, result, stopped: result.stopped };
}

/**
 * Mark one runner as draining and call the drain hook. Same claim and stale rules as a plan.
 * @returns {Promise<{done: string[], failed: object[], stopped: string|null, noop?: boolean}>}
 */
export async function drainOne({ id, config, statusStore, compute, demand, drainRunner, execute = false, now = () => Date.now(), log }) {
  if (existsSync(config.stopFile)) {
    log.warn('runner-pool.stopped', `stop file ${config.stopFile} exists, no actions taken`, { stopFile: config.stopFile });
    return { done: [], failed: [], stopped: 'stop-file' };
  }
  const { state } = await loadState(statusStore, config.stateKey);
  const known = state.runners[id] ?? demand?.runners.find((r) => r.id === id);
  if (!known) throw new Error(`cannot drain ${id}: not a runner in the pool state or the demand`);
  if (state.runners[id]?.draining) {
    log.info('runner-pool.drain.noop', `${id} is already draining, nothing changed`, { runner: id });
    return { done: [], failed: [], stopped: null, noop: true };
  }
  if (!execute) {
    log.info('runner-pool.drain.dry-run', `dry run: would mark ${id} draining and call the drain hook, nothing changed (add --execute)`, { runner: id });
    return { done: [], failed: [], stopped: null, noop: true };
  }
  const fleet = demand ? demand.runners.length : Object.keys(state.runners).length;
  const plan = { basis: state.opSeq, fleet, desired: fleet, reasons: [], actions: [{ type: 'drain', id, manual: true, key: `${state.opSeq}:drain:0` }] };
  return executePlan({ plan, config, compute, statusStore, demand, drainRunner, now, log });
}

/** Summary of the stored state, with spend brought up to date. */
export function describeState(state, config, nowMs) {
  const spend = accrue(state.spend, nowMs, config.costPerRunnerHour);
  return {
    runners: Object.values(state.runners).map((r) => ({ id: r.id, draining: Boolean(r.draining), createdAt: r.createdAt })),
    spendToday: Number(spend.units.toFixed(4)),
    maxSpendPerDay: config.maxSpendPerDay,
    lastScaleUpAt: state.lastScaleUpAt,
    lastScaleDownAt: state.lastScaleDownAt,
    replacementsLastHour: recentReplacements(state, nowMs).length,
    unconfirmedOps: Object.entries(state.ops).filter(([, o]) => o.status === 'pending' || o.status === 'unknown').map(([k, o]) => ({ key: k, status: o.status })),
    stopFile: existsSync(config.stopFile),
  };
}
