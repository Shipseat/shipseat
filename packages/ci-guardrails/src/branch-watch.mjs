// Default-branch alarm: a pure state machine plus an executor that talks to the hub ports.
import { readFileSync } from 'node:fs';
import { WORK_STATES } from '@shipseat/hub';

export const CONCLUSIONS = ['success', 'failure', 'cancelled', 'pending'];
export const INITIAL_STATE = Object.freeze({ status: 'green', failures: 0, successes: 0, lastKey: null });

/**
 * Check an observation's shape; throws an Error naming the bad field.
 * @param {{branch:string, sha:string, conclusion:string, url?:string}} obs
 */
export function assertObservation(obs) {
  if (obs === null || typeof obs !== 'object') throw new Error('observation must be an object');
  for (const k of ['branch', 'sha']) if (typeof obs[k] !== 'string' || !obs[k]) throw new Error(`observation.${k} must be a non-empty string`);
  if (!CONCLUSIONS.includes(obs.conclusion)) throw new Error(`observation.conclusion must be one of ${CONCLUSIONS.join(', ')}, got ${obs.conclusion}`);
  if (obs.url !== undefined && typeof obs.url !== 'string') throw new Error('observation.url must be a string');
}

/**
 * Pure transition. Returns the next state and the actions to execute; never mutates its input.
 * Observations for other branches, and cancelled or pending runs, change nothing.
 * Replaying the same sha and conclusion changes nothing.
 * @param {object|null|undefined} prev previous state
 * @param {{branch:string, sha:string, conclusion:string, url?:string}} obs
 * @param {{defaultBranch:string, failuresToAlarm:number, successesToRecover:number}} config
 * @returns {{state: object, actions: {type:'open-alert'|'update-alert'|'close-alert', observation: object}[]}}
 */
export function evaluate(prev, obs, config) {
  assertObservation(obs);
  const state = { ...INITIAL_STATE, ...prev };
  const same = { state, actions: [] };
  if (obs.branch !== config.defaultBranch || obs.conclusion === 'cancelled' || obs.conclusion === 'pending') return same;
  const key = `${obs.sha}:${obs.conclusion}`;
  if (state.lastKey === key) return same;
  const next = { ...state, lastKey: key };
  const act = (type) => ({ state: next, actions: [{ type, observation: obs }] });

  if (obs.conclusion === 'failure') {
    next.failures += 1;
    next.successes = 0;
    if (state.status === 'red') return act('update-alert');
    if (next.failures >= config.failuresToAlarm) { next.status = 'red'; return act('open-alert'); }
    return { state: next, actions: [] };
  }
  next.successes += 1;
  next.failures = 0;
  if (state.status === 'red' && next.successes >= config.successesToRecover) {
    next.status = 'green';
    next.successes = 0;
    return act('close-alert');
  }
  if (state.status === 'green') next.successes = 0;
  return { state: next, actions: [] };
}

/**
 * A status source reading one observation from a JSON file.
 * A real source is any async function returning the same shape (see the README).
 * @param {string} file
 * @returns {() => Promise<object>}
 */
export function fileObservationSource(file) {
  return async () => {
    let obs;
    try { obs = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`cannot read observation file ${file}: ${err.message}`); }
    try { assertObservation(obs); } catch (err) { throw new Error(`${file}: ${err.message}`); }
    return obs;
  };
}

const OPEN_STATES = WORK_STATES.filter((s) => s !== 'delivered');

async function findAlerts(tracker, label) {
  const found = [];
  for (const state of OPEN_STATES) found.push(...(await tracker.listItems({ labels: [label], state, limit: 100 })).items);
  return found;
}

const render = (template, obs) => {
  const vars = { branch: obs.branch, sha: obs.sha, shortSha: obs.sha.slice(0, 7), conclusion: obs.conclusion, url: obs.url ?? '' };
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
};

const body = (obs) => [`Branch: ${obs.branch}`, `Commit: ${obs.sha}`, `Conclusion: ${obs.conclusion}`, obs.url ? `Run: ${obs.url}` : null].filter(Boolean).join('\n');

/**
 * Execute actions through the ports. Every action finds the alert by label first, so reruns never duplicate it.
 * @param {object[]} actions
 * @param {{workTracker:object, notifier:object, config:object, log:object}} ctx
 */
export async function executeActions(actions, { workTracker, notifier, config, log }) {
  const { label, titleTemplate, channel } = config.alert;
  for (const { type, observation: obs } of actions) {
    const existing = await findAlerts(workTracker, label);
    const title = render(titleTemplate, obs);
    if (type === 'close-alert') {
      if (!existing.length) log.warn('branch-watch.alert.missing', `no open item labelled ${label} to close`, { label });
      for (const item of existing) {
        await workTracker.addComment(item.id, `Recovered: ${obs.branch} is green at ${obs.sha}.${obs.url ? ` Run: ${obs.url}` : ''}`);
        await workTracker.updateItem(item.id, { state: 'delivered' });
        log.info('branch-watch.alert.closed', `closed item ${item.id}`, { itemId: item.id });
      }
      await notifier.notify({ channel, text: `${obs.branch} is green again at ${obs.sha.slice(0, 7)}.` });
    } else if (existing.length) {
      const item = existing[0];
      await workTracker.updateItem(item.id, { title, body: body(obs) });
      if (type === 'update-alert') await workTracker.addComment(item.id, `Still failing at ${obs.sha}.${obs.url ? ` Run: ${obs.url}` : ''}`);
      log.info('branch-watch.alert.updated', `updated item ${item.id}`, { itemId: item.id });
    } else {
      const item = await workTracker.createItem({ title, body: body(obs), labels: [label] });
      log.info('branch-watch.alert.opened', `opened item ${item.id}`, { itemId: item.id });
      await notifier.notify({ channel, text: `${title}${obs.url ? ` ${obs.url}` : ''}` });
    }
  }
}

/**
 * One watch cycle: observe, evaluate, execute, persist. Actions run before the state is saved,
 * so a crash in between replays them, and they are safe to replay.
 * @param {{getObservation:()=>Promise<object>, workTracker:object, notifier:object, statusStore:object, config:object, log:object}} ctx
 * @returns {Promise<{state:object, actions:object[], changed:boolean}>}
 */
export async function runBranchWatch({ getObservation, workTracker, notifier, statusStore, config, log }) {
  return log.action('branch-watch', async () => {
    const obs = await getObservation();
    const record = await statusStore.get(config.stateKey);
    const { state, actions } = evaluate(record?.value, obs, config);
    await executeActions(actions, { workTracker, notifier, config, log });
    const changed = !record || JSON.stringify(record.value) !== JSON.stringify(state);
    if (changed) await statusStore.put(config.stateKey, state, { expectedVersion: record?.version ?? 0 });
    log.info(changed ? 'branch-watch.result' : 'branch-watch.unchanged', changed ? `status ${state.status}` : 'nothing changed', { status: state.status, actions: actions.map((a) => a.type), branch: obs.branch });
    return { state, actions, changed };
  });
}
