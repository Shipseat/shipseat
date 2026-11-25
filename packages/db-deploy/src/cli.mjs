// Command line: `plan | apply | verify | check` with the common flags. Returns an exit code.
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createLogger } from '@shipseat/log';
import { checkFiles } from './check.mjs';
import { DEFAULT_CONFIG_FILE, loadConfig } from './config.mjs';
import { apply, plan, verify } from './deploy.mjs';
import { createEngine as createMemoryEngine } from './engines/memory.mjs';

export const COMMANDS = ['plan', 'apply', 'verify', 'check'];

const OPTIONS = {
  config: { type: 'string', default: DEFAULT_CONFIG_FILE },
  env: { type: 'string' },
  catalog: { type: 'string' },
  include: { type: 'string', multiple: true, default: [] },
  'engine-module': { type: 'string' },
  'allow-missing': { type: 'boolean', default: false },
};

/** Load `createEngine(config)` from a module path, or use the in-memory engine. */
export async function loadEngine(config, modulePath) {
  if (!modulePath) return createMemoryEngine(config);
  const mod = await import(pathToFileURL(resolve(modulePath)).href);
  if (typeof mod.createEngine !== 'function') throw new Error(`engine module ${modulePath} must export createEngine(config)`);
  return mod.createEngine(config);
}

/** Make the default logger: JSON lines on stdout, plus a file when SHIPSEAT_LOG_DIR is set. */
export function defaultLogger(env = process.env) {
  return createLogger({ repo: env.SHIPSEAT_REPO ?? 'shipseat', component: 'db-deploy', runId: env.SHIPSEAT_RUN_ID, file: env.SHIPSEAT_LOG_DIR && join(env.SHIPSEAT_LOG_DIR, 'db-deploy.jsonl') });
}

/**
 * Run one command.
 * @param {string} command one of COMMANDS
 * @param {string[]} argv flags after the command name
 * @returns {Promise<number>} exit code: 0 ok, 1 refused or failed
 */
export async function runCommand(command, argv, log = defaultLogger()) {
  if (!COMMANDS.includes(command)) { log.error('db-deploy.usage', `unknown command ${command}; use one of ${COMMANDS.join(', ')}`); return 1; }
  let values, config, engine;
  try {
    ({ values } = parseArgs({ args: argv, options: OPTIONS, strict: true }));
    config = loadConfig(values.config);
    if (command !== 'check') engine = await loadEngine(config, values['engine-module']);
  } catch (err) {
    log.error('db-deploy.error', err.message);
    return 1;
  }
  const include = values.include.flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean);
  try {
    // log.action records start, ok or fail with the error message, so failures are not logged again here.
    if (command === 'check') await runCheck(config, log);
    else await { plan, apply, verify }[command](config, engine, log, { env: values.env, catalog: values.catalog, include, allowMissing: values['allow-missing'] });
    return 0;
  } catch {
    return 1;
  } finally {
    await engine?.close();
  }
}

function runCheck(config, log) {
  return log.action('db-deploy.check', async () => {
    const violations = checkFiles(config);
    for (const v of violations) log.error('db-deploy.violation', `${v.file}:${v.line}: ${v.message}`, { catalog: v.catalog, file: v.file, line: v.line });
    if (violations.length) throw new Error(`check found ${violations.length} violation(s), first: ${violations[0].file}:${violations[0].line}: ${violations[0].message}`);
    log.info('db-deploy.summary', 'check clean: 0 violations');
  });
}

/** Entry for the `src/bin/*.mjs` command files. */
export async function cli(command) {
  process.exitCode = await runCommand(command, process.argv.slice(2));
}
