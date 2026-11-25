// Command implementations. Each returns an exit code and logs through the injected logger.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { loadConfig } from './config.mjs';
import { checkWorkflows } from './rules.mjs';
import { runBranchWatch, fileObservationSource } from './branch-watch.mjs';
import { supersededRuns, executeCancels } from './cancel.mjs';
import { readJson, validateMonitors, probeAll } from './monitors.mjs';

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

async function importModule(path, what) {
  try { return await import(pathToFileURL(resolve(path)).href); } catch (err) { throw new Error(`cannot load ${what} module ${path}: ${err.message}`); }
}

/** check-workflows <dir> [--config file] */
export async function checkWorkflowsCommand(argv, { log }) {
  const { positional, values } = parseArgs(argv, { values: ['config'] });
  if (positional.length !== 1) throw new Error('usage: check-workflows <dir> [--config file]');
  const config = loadConfig(values.config);
  const { files, violations } = checkWorkflows(positional[0], config);
  for (const v of violations) {
    (v.severity === 'error' ? log.error : log.warn)('workflow.violation', `${v.file}:${v.line} ${v.rule}: ${v.message}`, { file: v.file, line: v.line, rule: v.rule, severity: v.severity });
  }
  const errors = violations.filter((v) => v.severity === 'error').length;
  log.info('check-workflows.result', `${files.length} files, ${errors} errors, ${violations.length - errors} warnings`, { files: files.length, errors, warnings: violations.length - errors });
  return errors ? 1 : 0;
}

/** branch-watch --observation-file file --providers module [--config file] */
export async function branchWatchCommand(argv, { log }) {
  const { values } = parseArgs(argv, { values: ['config', 'observation-file', 'providers'] });
  if (!values['observation-file'] || !values.providers) throw new Error('usage: branch-watch --observation-file <file> --providers <module> [--config file]');
  const config = loadConfig(values.config);
  const mod = await importModule(values.providers, 'providers');
  if (typeof mod.createProviders !== 'function') throw new Error(`providers module ${values.providers} must export createProviders({ config, log })`);
  const { workTracker, notifier, statusStore } = await mod.createProviders({ config, log });
  for (const [name, p] of Object.entries({ workTracker, notifier, statusStore })) if (!p) throw new Error(`providers module ${values.providers} did not return ${name}`);
  await runBranchWatch({ getObservation: fileObservationSource(values['observation-file']), workTracker, notifier, statusStore, config, log });
  return 0;
}

/** plan-cancel --runs-file file [--execute --cancel-module module] [--config file] */
export async function planCancelCommand(argv, { log }) {
  const { values, flags } = parseArgs(argv, { values: ['config', 'runs-file', 'cancel-module'], flags: ['execute'] });
  if (!values['runs-file']) throw new Error('usage: plan-cancel --runs-file <file> [--execute --cancel-module <module>] [--config file]');
  if (flags.execute && !values['cancel-module']) throw new Error('--execute needs --cancel-module <module exporting cancelRun(id)>');
  const config = loadConfig(values.config);
  const runs = readJson(values['runs-file'], 'runs file');
  if (!Array.isArray(runs)) throw new Error(`runs file ${values['runs-file']} must contain an array`);
  const ids = supersededRuns(runs, config);
  log.info('plan-cancel.plan', `${ids.length} superseded runs`, { count: ids.length, ids, execute: Boolean(flags.execute) });
  if (!flags.execute) return 0;
  const mod = await importModule(values['cancel-module'], 'cancel');
  if (typeof mod.cancelRun !== 'function') throw new Error(`cancel module ${values['cancel-module']} must export cancelRun(id)`);
  const { failed } = await executeCancels(ids, mod.cancelRun, log);
  return failed.length ? 1 : 0;
}

/** monitors validate|list|probe [--file file] [--config file] */
export async function monitorsCommand(argv, { log, fetchFn, now } = {}) {
  const { positional, values } = parseArgs(argv, { values: ['config', 'file'] });
  const sub = positional[0];
  if (positional.length !== 1 || !['validate', 'list', 'probe'].includes(sub)) throw new Error('usage: monitors validate|list|probe [--file file] [--config file]');
  const { monitors: cfg } = loadConfig(values.config);
  const file = values.file ?? cfg.file;
  const doc = readJson(file, 'monitors file');
  const errors = validateMonitors(doc, cfg);
  if (errors.length) {
    for (const e of errors) log.error('monitors.invalid', `${file}: ${e}`, { file });
    return 1;
  }
  if (sub === 'validate') { log.info('monitors.valid', `${file}: ${doc.monitors.length} monitors valid`, { count: doc.monitors.length }); return 0; }
  if (sub === 'list') {
    for (const m of doc.monitors) log.info('monitors.item', `${m.id} ${m.kind} every ${m.intervalSeconds}s`, { monitor: m.id, kind: m.kind, intervalSeconds: m.intervalSeconds, owner: m.owner, runbook: m.runbook });
    return 0;
  }
  const heartbeats = doc.monitors.some((m) => m.kind === 'heartbeat') ? readOptionalJson(cfg.heartbeatFile) : {};
  const results = await probeAll({ monitors: doc.monitors, cfg, heartbeats, fetchFn, now, log });
  const failed = results.filter((r) => !r.ok).length;
  log.info('monitors.probe.result', `${results.length - failed} ok, ${failed} failed`, { ok: results.length - failed, failed });
  return failed ? 1 : 0;
}

function readOptionalJson(file) {
  try { return readJson(file, 'heartbeat file'); } catch (err) {
    if (/not found/.test(err.message)) return {};
    throw err;
  }
}

const COMMANDS = {
  'check-workflows': checkWorkflowsCommand,
  'branch-watch': branchWatchCommand,
  'plan-cancel': planCancelCommand,
  monitors: monitorsCommand,
};

/** Entry for the files in src/cmd: build the logger from the Shipseat environment, run, set the exit code. */
export async function cliMain(name, argv = process.argv.slice(2), env = process.env) {
  const log = createLogger({
    repo: env.SHIPSEAT_REPO ?? 'shipseat',
    component: `ci-guardrails.${name}`,
    runId: env.SHIPSEAT_RUN_ID,
    file: env.SHIPSEAT_LOG_DIR && resolve(env.SHIPSEAT_LOG_DIR, 'ci-guardrails.jsonl'),
  });
  try {
    process.exitCode = await COMMANDS[name](argv, { log });
  } catch (err) {
    log.error(`${name}.fail`, err.message);
    process.exitCode = 1;
  }
}
