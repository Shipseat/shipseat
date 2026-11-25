// One observe-decide-execute pass over a change, and the watch loop around it.
import { existsSync } from 'node:fs';
import { isProviderError } from '@shipseat/hub';
import { decide, initialState } from './decide.mjs';
import { observe } from './observe.mjs';
import { runFixerCommand } from './fixer.mjs';

const stateKey = (config, id) => `${config.stateKey}/${id}`;
const short = (sha) => String(sha).slice(0, 8);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Read the persisted state of a change. Returns {state, version}; version 0 means never stored. */
export async function loadState(config, statusStore, id) {
  const stored = await statusStore.get(stateKey(config, id));
  return { state: stored?.value ?? initialState(), version: stored?.version ?? 0 };
}

async function perform(action, { id, obs, providers, config, runFixer, env, log }) {
  const { changeReview, notifier, workTracker } = providers;
  switch (action.type) {
    case 'request-review':
      await notifier.notify({ channel: config.channel, text: `change ${id}: review requested from ${config.reviewerIdentity} at ${short(obs.headSha)}` });
      return;
    case 'notify':
      await notifier.notify({ channel: config.channel, text: `change ${id}: ${action.text}` });
      return;
    case 'label': {
      const current = (await changeReview.getChange(id)).labels ?? [];
      const next = [...current.filter((l) => !action.remove.includes(l)), ...action.add.filter((l) => !current.includes(l))];
      if (!same(next, current)) await changeReview.setLabels(id, next);
      return;
    }
    case 'merge':
      await changeReview.merge(id, { sha: obs.headSha, identity: config.mergerIdentity });
      return;
    case 'give-up':
      log.error('autopilot.gave-up', action.reason, { change: id, sha: obs.headSha });
      if (workTracker && obs.workItemId) await workTracker.addComment(obs.workItemId, `pr-autopilot stopped on change ${id}: ${action.reason}`);
      return;
    case 'run-fixer': {
      const res = await runFixer({ fixer: config.fixer, env, context: { change: id, sha: obs.headSha, reason: action.reason } });
      log.info('autopilot.fixer.result', res.error ?? 'fixer finished', { change: id, sha: obs.headSha, exitCode: res.exitCode, timedOut: res.timedOut, outputTail: String(res.output ?? '').slice(-500) });
      if (!res.ok) throw new Error(res.error ?? `fixer failed on change ${id}`);
      const after = await changeReview.getChange(id);
      if (after.headSha === obs.headSha) throw new Error(`fixer exited cleanly but change ${id} head did not move from ${obs.headSha}`);
      return;
    }
    default:
      throw new Error(`unknown action ${action.type}`);
  }
}

/**
 * Observe one change, decide, and print the plan. Nothing changes unless `execute` is true.
 * State is stored before any action runs, with a revision check, so two loops cannot both act.
 * @param {object} args
 * @param {string} args.id change id
 * @param {object} args.config validated config
 * @param {{changeReview: object, notifier: object, statusStore: object, observer: object, workTracker?: object}} args.providers
 * @param {object} args.log logger
 * @param {boolean} [args.execute] false (default) is a dry run
 * @param {Function} [args.runFixer] replaces the real fixer process, for tests and the example
 * @param {object} [args.env] environment the fixer allowlist reads from
 * @returns {Promise<{id: string, sha: string, phase: string, reason: string, actions: object[], executed: string[], failed: string[], halted: boolean, contended: boolean, dryRun: boolean}>}
 */
export function runStep({ id, config, providers, log, execute = false, runFixer = runFixerCommand, env = process.env }) {
  id = String(id);
  return log.action('autopilot.step', async () => {
    const obs = await observe(id, providers);
    const { state: prev, version } = await loadState(config, providers.statusStore, id);
    const { state, actions } = decide(prev, obs, config);
    const ctx = { change: id, sha: obs.headSha };
    const result = { id, sha: obs.headSha, phase: state.phase, reason: state.reason, actions, executed: [], failed: [], halted: false, contended: false, dryRun: !execute };

    result.halted = existsSync(config.stopFile);
    if (result.halted) log.warn('autopilot.halted', `kill switch ${config.stopFile} exists, no action will run`, ctx);
    log.info('autopilot.plan', `${state.phase}: ${actions.length} actions`, { ...ctx, phase: state.phase, reason: state.reason, actions: actions.map((a) => a.type), dryRun: !execute });
    if (!execute) { log.info('autopilot.dry-run', 'dry run, nothing changed; use --execute to act', ctx); return result; }
    if (result.halted) return result;
    if (!actions.length && same(state, prev)) { log.info('autopilot.unchanged', 'nothing to do, state unchanged', ctx); return result; }

    let current = version;
    try { current = (await providers.statusStore.put(stateKey(config, id), state, { expectedVersion: version })).version; } catch (err) {
      if (!isProviderError(err, 'conflict') && !isProviderError(err, 'stale')) throw err;
      result.contended = true;
      log.warn('autopilot.contended', `another loop updated change ${id} first, skipping this pass`, ctx);
      return result;
    }

    for (const action of actions) {
      try {
        await log.action(`autopilot.action.${action.type}`, () => perform(action, { id, obs, providers, config, runFixer, env, log }), ctx);
        result.executed.push(action.type);
      } catch (err) {
        result.failed.push(`${action.type}: ${err.message}`);
        if (action.type === 'run-fixer') {
          // The attempt stays spent; forgetting the failure keys lets the next pass try again until the limit.
          state.failureKeys = state.failureKeys.filter((k) => !k.startsWith(`${obs.headSha}|`));
          await providers.statusStore.put(stateKey(config, id), state, { expectedVersion: current });
        }
        return result;
      }
      if (action.type === 'merge') {
        state.phase = 'merged';
        state.reason = 'merged by the loop';
        result.phase = state.phase;
        result.reason = state.reason;
        current = (await providers.statusStore.put(stateKey(config, id), state, { expectedVersion: current })).version;
        await providers.notifier.notify({ channel: config.channel, text: `change ${id}: merged ${short(obs.headSha)} as ${config.mergerIdentity}` });
      }
    }
    return result;
  }, { change: id });
}

const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/**
 * Loop over the changes the observer lists for the watch label. A failing change is logged and skipped.
 * @param {object} args same as runStep, plus:
 * @param {boolean} [args.once] run a single cycle
 * @param {AbortSignal} [args.signal] stops the loop between cycles
 * @param {Function} [args.sleepFn] replaces the wait, for tests
 * @returns {Promise<{cycles: number, results: object[], errors: number}>}
 */
export async function runWatch({ config, providers, log, execute = false, once = false, signal, sleepFn = sleep, runFixer, env }) {
  let cycles = 0;
  let errors = 0;
  let results = [];
  do {
    results = [];
    const ids = await providers.observer.listChanges({ label: config.watchLabel });
    log.info('autopilot.watch.cycle', `${ids.length} changes with label ${config.watchLabel}`, { count: ids.length, cycle: cycles + 1 });
    for (const id of ids) {
      try { results.push(await runStep({ id, config, providers, log, execute, runFixer, env })); } catch (err) {
        errors += 1;
        log.error('autopilot.watch.change-failed', `change ${id}: ${err.message}`, { change: String(id) });
      }
    }
    cycles += 1;
    if (once || signal?.aborted) break;
    await sleepFn(config.intervalSeconds * 1000, signal);
  } while (!signal?.aborted);
  return { cycles, results, errors };
}
