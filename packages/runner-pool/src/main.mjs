// Public API, and the entry point for `shipseat run runner-pool example`:
// walks a pool through scale-up, a repeated run, scale-down and destroy with in-memory providers and a fake clock.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { MemoryCompute, MemoryStatusStore, MemoryNotifier } from '@shipseat/hub/memory';
import { loadConfig } from './config.mjs';
import { runApply, loadState } from './apply.mjs';

export { DEFAULTS, validateConfig, resolveConfig, loadConfig } from './config.mjs';
export { planPool } from './plan.mjs';
export { executePlan, runApply, drainOne, loadState, logPlan, describeState } from './apply.mjs';
export { demandErrors, assertDemand, fileDemandSource } from './demand.mjs';
export { emptyState, accrue } from './state.mjs';

const examples = fileURLToPath(new URL('../examples/', import.meta.url));

/**
 * Run the bundled scenario.
 * @param {{log: object}} ctx
 */
export async function run({ log }) {
  return log.action('runner-pool.example', async () => {
    const config = loadConfig(join(examples, 'runner-pool.config.json'));
    const providers = { compute: new MemoryCompute(), statusStore: new MemoryStatusStore(), notifier: new MemoryNotifier() };
    let clock = Date.parse('2030-01-01T12:00:00Z');
    const demandFor = (queued, idleSeconds) => async () => {
      const { state } = await loadState(providers.statusStore, config.stateKey);
      const runners = Object.keys(state.runners).map((id) => ({ id, state: queued ? 'busy' : 'idle', ageSeconds: 600, idleSeconds: queued ? 0 : idleSeconds }));
      return { queued, running: queued ? runners.length : 0, idle: queued ? 0 : runners.length, runners };
    };
    const step = async (queued, idleSeconds, advanceSeconds) => {
      clock += advanceSeconds * 1000;
      return (await runApply({ ...providers, config, getDemand: demandFor(queued, idleSeconds), execute: true, now: () => clock, log })).plan.actions.map((a) => a.type);
    };

    const scaleUp = await step(6, 0, 0);
    const repeat = await step(6, 0, 1);
    const drain = await step(0, 900, 600);
    const destroy = await step(0, 30, 10);
    const { state } = await loadState(providers.statusStore, config.stateKey);
    return { ok: true, scaleUp, repeat, drain, destroy, runnersLeft: Object.keys(state.runners).length };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'runner-pool', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'runner-pool.jsonl') });
  await run({ log }).catch(() => { process.exitCode = 1; });
}
