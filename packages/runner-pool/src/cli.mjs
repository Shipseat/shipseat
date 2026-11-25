// Command implementations. Each returns an exit code and logs through the injected logger.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { MemoryStatusStore } from '@shipseat/hub/memory';
import { loadConfig } from './config.mjs';
import { fileDemandSource } from './demand.mjs';
import { planPool } from './plan.mjs';
import { loadState, logPlan, runApply, drainOne, describeState } from './apply.mjs';

/** Parse `--name value` and `--flag` arguments. Unknown flags are errors. */
export function parseArgs(argv, { values = [], flags = [] } = {}) {
  const out = { positional: [], values: {}, flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out.positional.push(a); continue; }
    const name = a.slice(2);
    if (flags.includes(name)) out.flags[name] = true;
    else if (values.includes(name)) {
      if (i + 1 >= argv.length) throw new Error(`--${name} needs a value`);
      out.values[name] = argv[++i];
    } else throw new Error(`unknown option ${a}`);
  }
  return out;
}

async function loadProviders(file, config, log) {
  if (!file) return {};
  let mod;
  try { mod = await import(pathToFileURL(resolve(file)).href); } catch (err) { throw new Error(`cannot load providers module ${file}: ${err.message}`); }
  if (typeof mod.createProviders !== 'function') throw new Error(`providers module ${file} must export createProviders({ config, log })`);
  return mod.createProviders({ config, log });
}

const need = (providers, names, file, command) => {
  for (const n of names) if (!providers[n]) throw new Error(`${command} needs ${n} from --providers ${file ?? '<module>'}`);
};

function demandSource(values, providers, command) {
  const getDemand = values['demand-file'] ? fileDemandSource(values['demand-file']) : providers.getDemand;
  if (!getDemand) throw new Error(`${command} needs --demand-file <file> or a getDemand export from --providers`);
  return getDemand;
}

/** plan --demand-file file [--providers module] [--config file] */
export async function planCommand(argv, { log, now = () => Date.now() }) {
  const { values } = parseArgs(argv, { values: ['config', 'demand-file', 'providers'] });
  const config = loadConfig(values.config);
  const providers = await loadProviders(values.providers, config, log);
  const getDemand = demandSource(values, providers, 'plan');
  const statusStore = providers.statusStore ?? new MemoryStatusStore();
  if (!providers.statusStore) log.info('runner-pool.plan.state', 'no --providers: planning from an empty pool state');
  const { state } = await loadState(statusStore, config.stateKey);
  logPlan(log, planPool(await getDemand(), state, config, now()));
  return 0;
}

/** apply --demand-file file --providers module [--execute] [--config file] */
export async function applyCommand(argv, { log, now = () => Date.now() }) {
  const { values, flags } = parseArgs(argv, { values: ['config', 'demand-file', 'providers'], flags: ['execute'] });
  const config = loadConfig(values.config);
  const providers = await loadProviders(values.providers, config, log);
  need(providers, ['statusStore', 'compute'], values.providers, 'apply');
  const getDemand = demandSource(values, providers, 'apply');
  const { result, stopped } = await runApply({ ...providers, config, getDemand, execute: Boolean(flags.execute), now, log });
  if (stopped) return 1;
  return result?.failed.length ? 1 : 0;
}

/** status --providers module [--config file] */
export async function statusCommand(argv, { log, now = () => Date.now() }) {
  const { values } = parseArgs(argv, { values: ['config', 'providers'] });
  const config = loadConfig(values.config);
  const providers = await loadProviders(values.providers, config, log);
  need(providers, ['statusStore'], values.providers, 'status');
  const { state } = await loadState(providers.statusStore, config.stateKey);
  const s = describeState(state, config, now());
  log.info('runner-pool.status', `${s.runners.length} runner(s), spend today ${s.spendToday} of ${s.maxSpendPerDay}${s.stopFile ? ', stop file present' : ''}`, { spendToday: s.spendToday, maxSpendPerDay: s.maxSpendPerDay, lastScaleUpAt: s.lastScaleUpAt, lastScaleDownAt: s.lastScaleDownAt, replacementsLastHour: s.replacementsLastHour, stopFile: s.stopFile });
  for (const r of s.runners) log.info('runner-pool.status.runner', `${r.id}${r.draining ? ' draining' : ''}`, { runner: r.id, draining: r.draining, createdAt: r.createdAt });
  for (const o of s.unconfirmedOps) log.warn('runner-pool.status.unconfirmed', `operation ${o.key} is ${o.status}: check the provider for a machine with that name`, { key: o.key, status: o.status });
  return 0;
}

/** drain <id> --providers module [--demand-file file] [--execute] [--config file] */
export async function drainCommand(argv, { log, now = () => Date.now() }) {
  const { positional, values, flags } = parseArgs(argv, { values: ['config', 'demand-file', 'providers'], flags: ['execute'] });
  if (positional.length !== 1) throw new Error('usage: drain <id> --providers <module> [--demand-file file] [--execute] [--config file]');
  const config = loadConfig(values.config);
  const providers = await loadProviders(values.providers, config, log);
  need(providers, ['statusStore', 'compute'], values.providers, 'drain');
  const getDemand = values['demand-file'] ? fileDemandSource(values['demand-file']) : providers.getDemand;
  const demand = getDemand ? await getDemand() : undefined;
  const r = await drainOne({ id: positional[0], config, ...providers, demand, execute: Boolean(flags.execute), now, log });
  return r.stopped || r.failed.length ? 1 : 0;
}

/** check [--config file] [--demand-file file] */
export async function checkCommand(argv, { log }) {
  const { values } = parseArgs(argv, { values: ['config', 'demand-file'] });
  const config = loadConfig(values.config);
  if (values['demand-file']) await fileDemandSource(values['demand-file'])();
  const ceiling = config.maxRunners * 24 * config.costPerRunnerHour;
  log.info('runner-pool.check.ok', `config valid: ${config.minRunners}..${config.maxRunners} runners, spend cap ${config.maxSpendPerDay} per day`, { minRunners: config.minRunners, maxRunners: config.maxRunners, maxSpendPerDay: config.maxSpendPerDay });
  if (ceiling > config.maxSpendPerDay) log.warn('runner-pool.check.spend-binds', `maxRunners for a full day would cost ${ceiling}, above maxSpendPerDay ${config.maxSpendPerDay}: the spend cap can limit growth before maxRunners does`, { ceiling });
  return 0;
}

const COMMANDS = { plan: planCommand, apply: applyCommand, status: statusCommand, drain: drainCommand, check: checkCommand };

/** Entry for the files in src/cmd: build the logger from the Shipseat environment, run, set the exit code. */
export async function cliMain(name, argv = process.argv.slice(2), env = process.env) {
  const log = createLogger({
    repo: env.SHIPSEAT_REPO ?? 'shipseat',
    component: `runner-pool.${name}`,
    runId: env.SHIPSEAT_RUN_ID,
    file: env.SHIPSEAT_LOG_DIR && resolve(env.SHIPSEAT_LOG_DIR, 'runner-pool.jsonl'),
  });
  try {
    process.exitCode = await COMMANDS[name](argv, { log });
  } catch (err) {
    log.error(`runner-pool.${name}.fail`, err.message);
    process.exitCode = 1;
  }
}
