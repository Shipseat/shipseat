// Command implementations. Each returns an exit code and logs through the injected logger.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { assertShape } from '@shipseat/hub';
import { loadConfig, validateConfig, stopFileDir } from './config.mjs';
import { decide, evaluateGate } from './decide.mjs';
import { observe } from './observe.mjs';
import { runStep, runWatch, loadState } from './step.mjs';

export const CONFIG_FILE = 'pr-autopilot.config.json';

/** Parse `--name value` and `--flag` arguments. Unknown options are errors. */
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

/** Load the config file given by --config, else ./pr-autopilot.config.json when it exists, else the defaults. */
export function configFrom(path, log) {
  if (path) return loadConfig(path);
  if (existsSync(CONFIG_FILE)) return loadConfig(CONFIG_FILE);
  log.info('config.default', `no ${CONFIG_FILE} here, using built-in defaults (autoMerge off)`);
  return validateConfig({}).config;
}

/** Import a providers module and check it returns every port the loop needs. */
export async function loadProviders(path, { config, log }) {
  if (!path) throw new Error('--providers <module> is required');
  let mod;
  try { mod = await import(pathToFileURL(resolve(path)).href); } catch (err) { throw new Error(`cannot load providers module ${path}: ${err.message}`); }
  if (typeof mod.createProviders !== 'function') throw new Error(`providers module ${path} must export createProviders({ config, log })`);
  const p = await mod.createProviders({ config, log });
  for (const name of ['changeReview', 'notifier', 'statusStore', 'observer']) if (!p?.[name]) throw new Error(`providers module ${path} did not return ${name}`);
  if (typeof p.observer.getSignals !== 'function' || typeof p.observer.listChanges !== 'function') throw new Error(`providers module ${path}: observer needs getSignals(id, change) and listChanges({ label })`);
  assertShape('changeReview', p.changeReview, typeof p.changeReview.merge === 'function' ? ['merge'] : []);
  assertShape('notifier', p.notifier);
  assertShape('statusStore', p.statusStore);
  if (p.workTracker) assertShape('workTracker', p.workTracker);
  return p;
}

const COMMON = { values: ['config', 'providers'] };

/** step <change-id> --providers module [--config file] [--execute] */
export async function stepCommand(argv, { log, runFixer }) {
  const { positional, values, flags } = parseArgs(argv, { ...COMMON, flags: ['execute'] });
  if (positional.length !== 1) throw new Error('usage: step <change-id> --providers <module> [--config file] [--execute]');
  const config = configFrom(values.config, log);
  const providers = await loadProviders(values.providers, { config, log });
  const r = await runStep({ id: positional[0], config, providers, log, execute: Boolean(flags.execute), runFixer });
  return r.failed.length ? 1 : 0;
}

/** watch --providers module [--config file] [--execute] [--once] */
export async function watchCommand(argv, { log, runFixer }) {
  const { positional, values, flags } = parseArgs(argv, { ...COMMON, flags: ['execute', 'once'] });
  if (positional.length) throw new Error('usage: watch --providers <module> [--config file] [--execute] [--once]');
  const config = configFrom(values.config, log);
  const providers = await loadProviders(values.providers, { config, log });
  const ac = new AbortController();
  const stop = () => ac.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const r = await runWatch({ config, providers, log, execute: Boolean(flags.execute), once: Boolean(flags.once), signal: ac.signal, runFixer });
    return r.errors || r.results.some((x) => x.failed.length) ? 1 : 0;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

/** status [<change-id>] --providers module [--config file] */
export async function statusCommand(argv, { log }) {
  const { positional, values } = parseArgs(argv, COMMON);
  if (positional.length > 1) throw new Error('usage: status [<change-id>] --providers <module> [--config file]');
  const config = configFrom(values.config, log);
  const { statusStore } = await loadProviders(values.providers, { config, log });
  const prefix = `${config.stateKey}/`;
  const keys = [];
  if (positional.length) keys.push(`${prefix}${positional[0]}`);
  else {
    let cursor;
    do {
      const page = await statusStore.list(prefix, { cursor });
      keys.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  if (!keys.length) log.info('autopilot.state.none', `no change has stored state under ${prefix}`);
  for (const key of keys) {
    const stored = await statusStore.get(key);
    if (!stored) { log.info('autopilot.state.none', `no stored state for ${key}`, { key }); continue; }
    const s = stored.value;
    log.info('autopilot.state', `${key}: ${s.phase}, ${s.attempts} fix attempts, ${s.reason}`, { key, phase: s.phase, attempts: s.attempts, headSha: s.headSha, version: stored.version });
  }
  return 0;
}

/** explain <change-id> --providers module [--config file] */
export async function explainCommand(argv, { log }) {
  const { positional, values } = parseArgs(argv, COMMON);
  if (positional.length !== 1) throw new Error('usage: explain <change-id> --providers <module> [--config file]');
  const config = configFrom(values.config, log);
  const providers = await loadProviders(values.providers, { config, log });
  const id = positional[0];
  const obs = await observe(id, providers);
  const { state: prev } = await loadState(config, providers.statusStore, id);
  const { state } = decide(prev, obs, config);
  const gate = evaluateGate(obs, config);
  log.info('autopilot.explain', `change ${id} would be ${state.phase}: ${state.reason}`, { change: id, sha: obs.headSha, phase: state.phase, autoMergeable: state.phase === 'ready-to-merge' && gate.ok });
  for (const reason of gate.reasons) log.info('autopilot.explain.reason', `not auto-mergeable: ${reason}`, { change: id, sha: obs.headSha });
  if (gate.ok) log.info('autopilot.explain.gate', 'every merge gate passes', { change: id, sha: obs.headSha });
  return 0;
}

/** check [--config file] [--providers module] */
export async function checkCommand(argv, { log }) {
  const { values } = parseArgs(argv, COMMON);
  const path = values.config ?? (existsSync(CONFIG_FILE) ? CONFIG_FILE : null);
  let raw = {};
  if (path) {
    try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (err) { log.error('check.config', `cannot read config ${path}: ${err.message}`, { file: path }); return 1; }
  } else log.info('check.config', `no ${CONFIG_FILE} here, checking the built-in defaults`);
  const { config, errors } = validateConfig(raw);
  for (const e of errors) log.error('check.config', `${path ?? 'defaults'}: ${e}`, { file: path });
  let bad = errors.length;
  log.info('check.identities', `author=${config.authorIdentity} reviewer=${config.reviewerIdentity} merger=${config.mergerIdentity}`);
  if (config.mergerIdentity === config.authorIdentity) log.warn('check.identities', 'mergerIdentity equals authorIdentity');
  if (!config.fixer.command) log.warn('check.fixer', 'no fixer configured: a failing change goes straight to needs-human');
  const dir = stopFileDir(config);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) { log.error('check.kill-switch', `directory ${dir} for stopFile ${config.stopFile} does not exist, the kill switch could not be created`, { stopFile: config.stopFile }); bad += 1; }
  else if (existsSync(config.stopFile)) log.warn('check.kill-switch', `kill switch is ON: ${config.stopFile} exists, nothing will execute`, { stopFile: config.stopFile });
  else log.info('check.kill-switch', `kill switch off; create ${config.stopFile} to halt the loop`, { stopFile: config.stopFile });
  if (values.providers) {
    try {
      const p = await loadProviders(values.providers, { config, log });
      if (typeof p.changeReview.merge !== 'function') log.warn('check.merge', `provider has no merge capability: the loop will stop at ${config.readyLabel}${config.autoMerge ? ' even though autoMerge is on' : ''}`);
    } catch (err) { log.error('check.providers', err.message); bad += 1; }
  }
  log.info('check.result', bad ? `${bad} problems` : `ok, autoMerge is ${config.autoMerge ? 'ON' : 'off'}`, { problems: bad, autoMerge: config.autoMerge });
  return bad ? 1 : 0;
}

const COMMANDS = { step: stepCommand, watch: watchCommand, status: statusCommand, explain: explainCommand, check: checkCommand };

/** Entry for the files in src/cmd: build the logger from the Shipseat environment, run, set the exit code. */
export async function cliMain(name, argv = process.argv.slice(2), env = process.env) {
  const log = createLogger({
    repo: env.SHIPSEAT_REPO ?? 'shipseat',
    component: `pr-autopilot.${name}`,
    runId: env.SHIPSEAT_RUN_ID,
    file: env.SHIPSEAT_LOG_DIR && resolve(env.SHIPSEAT_LOG_DIR, 'pr-autopilot.jsonl'),
  });
  try {
    process.exitCode = await COMMANDS[name](argv, { log });
  } catch (err) {
    log.error(`${name}.fail`, err.message);
    process.exitCode = 1;
  }
}
