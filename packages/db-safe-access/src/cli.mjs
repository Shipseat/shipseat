// Command line for db-safe-access. Every command goes through runCommand(); output goes through the logger.
// Exit codes: 0 ok, 1 the answer is no (refused, different, blocking found, a query failed), 2 usage or setup error.
import { parseArgs } from 'node:util';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { loadConfig, killSwitchReason } from './config.mjs';
import { checkSql, sha256 } from './guard.mjs';
import { runChecks, ChecksError } from './checks.mjs';
import { buildChains } from './blocking.mjs';
import { diffSchema, formatDiff, normalizeSnapshot } from './schema.mjs';
import { createEngine as createMemoryEngine } from './engines/memory.mjs';

export const COMMANDS = ['run-checks', 'guard', 'blocking', 'snapshot-schema', 'diff-schema'];

const OPTIONS = {
  config: { type: 'string' },
  'engine-module': { type: 'string' },
  file: { type: 'string' },
  out: { type: 'string' },
  polls: { type: 'string' },
  'interval-ms': { type: 'string' },
};

class UsageError extends Error {}

/** Load an engine: the module's createEngine(config), or the in-memory engine when no module is given. */
async function loadEngine(config, modulePath, cwd) {
  if (!modulePath) return createMemoryEngine(config);
  const mod = await import(pathToFileURL(resolve(cwd, modulePath)).href).catch((err) => { throw new UsageError(`engine module ${modulePath}: ${err.message}`); });
  if (typeof mod.createEngine !== 'function') throw new UsageError(`engine module ${modulePath} must export createEngine(config)`);
  const engine = await mod.createEngine(config);
  for (const m of ['query', 'blocking', 'snapshotSchema']) if (typeof engine?.[m] !== 'function') throw new UsageError(`engine module ${modulePath}: engine lacks method ${m}`);
  return engine;
}

const readJson = (file) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new UsageError(`${file}: ${err.message}`); }
};
const intFlag = (v, fallback, name) => {
  if (v === undefined) return fallback;
  if (!/^\d+$/.test(v)) throw new UsageError(`--${name} must be a whole number, got ${v}`);
  return Number(v);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const refuseIfKilled = (config, env) => {
  const reason = killSwitchReason(config, env);
  if (reason) throw new ChecksError(reason);
};

const handlers = {
  async guard({ values, positionals, config, log, cwd }) {
    const sql = values.file ? readFileSync(resolve(cwd, values.file), 'utf8') : positionals.join(' ');
    if (!sql.trim() && !values.file) throw new UsageError('guard needs a SQL string or --file <path>');
    const v = checkSql(sql, config);
    const fields = { sqlSha256: sha256(sql), ...(config.logSql ? { sql } : {}) };
    if (v.ok) { log.info('guard.allow', 'statement is allowed', fields); return 0; }
    log.warn('guard.deny', v.reason, { ...fields, rule: v.rule });
    return 1;
  },

  async 'run-checks'({ values, positionals, config, log, env, now, cwd }) {
    if (positionals.length !== 1) throw new UsageError('run-checks needs exactly one checks file: run-checks checks/<name>.json');
    const [arg] = positionals;
    const file = /[\\/]|\.json$/.test(arg) ? resolve(cwd, arg) : join(config.checksDir, `${arg}.json`);
    const engine = await loadEngine(config, values['engine-module'], cwd);
    try {
      const r = await runChecks(file, { engine, policy: config, log, env, now });
      log.info('checks.done', `${r.results.length - r.failed} of ${r.results.length} queries ok, results in ${r.resultsFile}`, { resultsFile: r.resultsFile, failed: r.failed });
      return r.failed ? 1 : 0;
    } catch (err) {
      if (err instanceof ChecksError) for (const p of err.problems) log.error('checks.problem', p);
      throw err;
    }
  },

  async blocking({ values, config, log, env, cwd }) {
    refuseIfKilled(config, env);
    const polls = intFlag(values.polls, config.blockingPolls, 'polls');
    const interval = intFlag(values['interval-ms'], config.blockingIntervalMs, 'interval-ms');
    const engine = await loadEngine(config, values['engine-module'], cwd);
    let chains = 0;
    for (let i = 1; i <= polls; i += 1) {
      const edges = await engine.blocking();
      const found = buildChains(edges);
      chains += found.length;
      if (!found.length) log.info('blocking.none', `poll ${i} of ${polls}: no blocking`, { poll: i });
      for (const c of found) log.warn('blocking.chain', `poll ${i} of ${polls}: ${c.path.join(' -> ')}${c.cycle ? ' (cycle)' : ''}`, { poll: i, path: c.path, waitMs: c.waitMs, resource: c.resource, cycle: c.cycle });
      if (i < polls) await sleep(interval);
    }
    return chains ? 1 : 0;
  },

  async 'snapshot-schema'({ values, config, log, env, cwd }) {
    refuseIfKilled(config, env);
    const engine = await loadEngine(config, values['engine-module'], cwd);
    const text = `${JSON.stringify(normalizeSnapshot(await engine.snapshotSchema()), null, 2)}\n`;
    const out = resolve(cwd, values.out ?? join(config.resultsDir, 'schema-snapshot.json'));
    if (existsSync(out) && readFileSync(out, 'utf8') === text) { log.info('snapshot.unchanged', `${out} already holds this schema, nothing written`, { file: out }); return 0; }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
    log.info('snapshot.written', `wrote ${out}`, { file: out });
    return 0;
  },

  async 'diff-schema'({ values, positionals, log, cwd }) {
    if (positionals.length !== 2) throw new UsageError('diff-schema needs two snapshot files: diff-schema <a.json> <b.json>');
    const [a, b] = positionals.map((p) => resolve(cwd, p));
    const d = diffSchema(readJson(a), readJson(b));
    if (values.out) {
      mkdirSync(dirname(resolve(cwd, values.out)), { recursive: true });
      writeFileSync(resolve(cwd, values.out), `${JSON.stringify({ a, b, ...d }, null, 2)}\n`);
    }
    if (d.equal) { log.info('diff.same', 'schemas are identical, nothing to report'); return 0; }
    for (const line of formatDiff(d)) log.warn('diff.change', line);
    log.warn('diff.summary', `${d.added.length} added, ${d.removed.length} removed, ${d.changed.length} changed`, { added: d.added.length, removed: d.removed.length, changed: d.changed.length });
    return 1;
  },
};

/**
 * Run one command. Returns the exit code; never throws for expected failures (they are logged by name).
 * @param {string} command one of COMMANDS
 * @param {string[]} argv arguments after the command name
 * @param {{log: object, env?: object, cwd?: string, now?: () => Date}} ctx
 */
export async function runCommand(command, argv, { log, env = process.env, cwd = process.cwd(), now = () => new Date() }) {
  if (!handlers[command]) { log.error('cli.usage', `unknown command ${command}; use one of ${COMMANDS.join(', ')}`); return 2; }
  try {
    return await log.action(`db-safe-access.${command}`, async () => {
      const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
      let config;
      try { config = loadConfig(values.config, cwd); } catch (err) { throw new UsageError(err.message); }
      return handlers[command]({ values, positionals, config, log, env, now, cwd });
    });
  } catch (err) {
    return err instanceof UsageError || String(err?.code).startsWith('ERR_PARSE_ARGS') ? 2 : 1;
  }
}

/** Entry for the one-file command scripts: build the logger from the Shipseat environment, run, set the exit code. */
export async function runEntry(command) {
  const env = process.env;
  const log = createLogger({
    repo: env.SHIPSEAT_REPO ?? 'shipseat',
    component: 'db-safe-access',
    runId: env.SHIPSEAT_RUN_ID,
    file: env.SHIPSEAT_LOG_DIR && join(env.SHIPSEAT_LOG_DIR, 'db-safe-access.jsonl'),
  });
  process.exitCode = await runCommand(command, process.argv.slice(2), { log, env });
}
