// Command implementations. Each returns an exit code and logs through the injected logger.
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertShape } from '@shipseat/hub';
import { createLogger } from '@shipseat/log';
import { loadConfig } from './config.mjs';
import { lockState, stopRequested } from './gates.mjs';
import { hasAtomicClaim, plan, run } from './train.mjs';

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

const PORTS = ['workTracker', 'sourceControl', 'changeReview', 'notifier', 'statusStore'];

async function loadProviders(file, config, log) {
  if (!file) throw new Error('--providers <module> is required (a module exporting createProviders({ config, log }))');
  let mod;
  try { mod = await import(pathToFileURL(resolve(file)).href); } catch (err) { throw new Error(`cannot load providers module ${file}: ${err.message}`); }
  if (typeof mod.createProviders !== 'function') throw new Error(`providers module ${file} must export createProviders({ config, log })`);
  const providers = await mod.createProviders({ config, log });
  for (const key of PORTS) if (!providers?.[key]) throw new Error(`providers module ${file} did not return ${key}`);
  return providers;
}

const common = { values: ['config', 'providers'] };

/** plan [--config file] --providers module */
export async function planCommand(argv, { log, now = new Date() }) {
  const { values } = parseArgs(argv, common);
  const config = loadConfig(values.config);
  const providers = await loadProviders(values.providers, config, log);
  const p = await plan({ config, providers, now });
  log.info('night-train.plan', p.wouldRun ? `would run item ${p.itemId}` : `blocked at ${p.gate}: ${p.reason}`, { ...p });
  return 0;
}

/** run [--execute] [--config file] --providers module */
export async function runCommand(argv, { log, now = new Date(), env = process.env }) {
  const { values, flags } = parseArgs(argv, { ...common, flags: ['execute'] });
  const config = loadConfig(values.config);
  if (!config.worker.command) throw new Error('worker.command is not configured');
  const providers = await loadProviders(values.providers, config, log);
  return (await run({ config, providers, log, execute: Boolean(flags.execute), now, env })).code;
}

/** status [--config file] --providers module */
export async function statusCommand(argv, { log, now = new Date() }) {
  const { values } = parseArgs(argv, common);
  const config = loadConfig(values.config);
  const providers = await loadProviders(values.providers, config, log);
  const last = (await providers.statusStore.get(`${config.statusKey}/lastRun`))?.value ?? null;
  const lock = lockState(config.lockFile, config.lockStaleSeconds, now);
  log.info('night-train.status', last ? `last run ${last.outcome}: ${last.reason}` : 'no run recorded yet', { lastRun: last, lockHeld: lock.held, lockStale: lock.stale, stopFile: stopRequested(config.stopFile) });
  return 0;
}

/** release <item> [--config file] --providers module */
export async function releaseCommand(argv, { log, now = new Date() }) {
  const { positional, values } = parseArgs(argv, common);
  if (positional.length !== 1) throw new Error('usage: release <item> [--config file] --providers <module>');
  const config = loadConfig(values.config);
  const providers = await loadProviders(values.providers, config, log);
  const id = positional[0];
  const lock = lockState(config.lockFile, config.lockStaleSeconds, now);
  if (lock.held && !lock.stale) throw new Error(`a run holds the lock (${config.lockFile}); wait for it or remove the lock first`);
  const item = await providers.workTracker.getItem(id);
  if (item.state !== 'claimed') { log.info('night-train.release.noop', `item ${id} is ${item.state}, nothing to release`, { itemId: id }); return 0; }
  if (hasAtomicClaim(providers.workTracker)) await providers.workTracker.release(id, config.owner);
  else await providers.workTracker.updateItem(id, { state: 'open' });
  log.info('night-train.release.ok', `released item ${id}`, { itemId: id });
  return 0;
}

/** check [--config file] --providers module: everything a run needs, without running it. */
export async function checkCommand(argv, { log }) {
  const { values } = parseArgs(argv, common);
  const config = loadConfig(values.config);
  const providers = await loadProviders(values.providers, config, log);
  const problems = [];
  if (!config.worker.command) problems.push('worker.command is not configured');
  if (!existsSync(config.repoDir) || !statSync(config.repoDir).isDirectory()) problems.push(`repoDir is not a directory: ${config.repoDir}`);
  for (const port of PORTS) {
    try { assertShape(port, providers[port]); } catch (err) { problems.push(err.message); }
  }
  const warnings = [];
  if (!hasAtomicClaim(providers.workTracker)) {
    (config.allowUnsafeClaim ? warnings : problems).push(config.allowUnsafeClaim
      ? 'workTracker lacks atomic-claim; running with allowUnsafeClaim (not safe for concurrent runners)'
      : 'workTracker lacks atomic-claim; unattended runs are refused (set allowUnsafeClaim to override)');
  }
  try { await providers.sourceControl.getRef(config.baseBranch); } catch (err) { problems.push(`base branch ${config.baseBranch}: ${err.message}`); }
  for (const w of warnings) log.warn('night-train.check.warning', w);
  for (const p of problems) log.error('night-train.check.problem', p);
  log.info('night-train.check', problems.length ? `${problems.length} problem(s)` : 'ready', { problems: problems.length, warnings: warnings.length });
  return problems.length ? 1 : 0;
}

const COMMANDS = { plan: planCommand, run: runCommand, status: statusCommand, release: releaseCommand, check: checkCommand };

/** Entry for the files in src/cmd: build the logger from the Shipseat environment, run, set the exit code. */
export async function cliMain(name, argv = process.argv.slice(2), env = process.env) {
  const log = createLogger({
    repo: env.SHIPSEAT_REPO ?? 'shipseat',
    component: `night-train.${name}`,
    runId: env.SHIPSEAT_RUN_ID,
    file: env.SHIPSEAT_LOG_DIR && resolve(env.SHIPSEAT_LOG_DIR, 'night-train.jsonl'),
  });
  try {
    process.exitCode = await COMMANDS[name](argv, { log, env });
  } catch (err) {
    log.error(`night-train.${name}.fail`, err.message);
    process.exitCode = 1;
  }
}
