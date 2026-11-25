// plan / apply / verify: compare the files on disk with the ledger in the database.
import { readFileSync } from 'node:fs';
import { MAINTENANCE_KIND, NON_PROD_KIND } from './config.mjs';
import { envAllows, fingerprint, parseHeader, scanCatalog } from './files.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** Raised when a run is refused or stops. `problems` lists every reason, each naming its file. */
export class DeployError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = 'DeployError';
    this.problems = problems;
  }
}

function selectCatalogs(config, only) {
  if (!only) return config.catalogs;
  if (!config.catalogs.includes(only)) throw new DeployError(`catalog ${only} is not in the config (catalogs: ${config.catalogs.join(', ')})`);
  return [only];
}

function checkInclude(config, include) {
  for (const kind of include) if (!config.kindOrder.includes(kind)) throw new DeployError(`--include ${kind}: not a kind in kindOrder (${config.kindOrder.join(', ')})`);
  return new Set(include);
}

/** Why a file that is not in the ledger will not run, or null when it will. */
function skipReason(config, file, header, env, include) {
  if (file.kind === MAINTENANCE_KIND && !include.has(MAINTENANCE_KIND)) return `${MAINTENANCE_KIND} runs only with --include ${MAINTENANCE_KIND}`;
  if (file.kind === NON_PROD_KIND && config.productionEnvironments.includes(env)) return `${NON_PROD_KIND} does not run in production environment ${env}`;
  if (!envAllows(header, env)) return `env header excludes environment ${env}`;
  return null;
}

/**
 * Read disk and ledgers and decide what would happen. Changes nothing.
 * @returns {Promise<{catalogs: object[], problems: string[]}>} problems = reasons to refuse (edited files, missing files, bad names or headers).
 */
export async function inspect(config, engine, { env, catalog, include = [], allowMissing = false } = {}) {
  if (!env) throw new DeployError('--env is required (the environment name decides which files run)');
  const includeSet = checkInclude(config, include);
  const result = { catalogs: [], problems: [], env };
  for (const name of selectCatalogs(config, catalog)) {
    const scan = scanCatalog(config, name);
    const c = { catalog: name, pending: [], skipped: [], upToDate: 0, changed: [], missing: [] };
    if (!scan.exists) result.problems.push(`${scan.dir}: catalog directory not found for catalog ${name}`);
    for (const p of scan.problems) result.problems.push(`${p.file}: ${p.message}`);
    const ledger = new Map((await engine.listApplied(name)).map((r) => [r.key, r]));
    const onDisk = new Set(scan.files.map((f) => f.key));
    for (const f of scan.files) {
      const row = ledger.get(f.key);
      const fp = fingerprint(f.sql);
      if (row) {
        if (row.fingerprint === fp) c.upToDate += 1;
        else {
          c.changed.push({ key: f.key, ledger: row.fingerprint, disk: fp });
          result.problems.push(`${name} ${f.key}: file changed after it was applied (ledger fingerprint ${row.fingerprint}, file fingerprint ${fp}); applied files are immutable, add a new numbered file instead`);
        }
        continue;
      }
      const header = parseHeader(f.sql);
      const reason = skipReason(config, f, header.env, env, includeSet);
      if (reason) { c.skipped.push({ key: f.key, reason }); continue; }
      if (!f.sql.trim()) { result.problems.push(`${f.path}: file is empty`); continue; }
      for (const e of header.errors) result.problems.push(`${f.path}:${e.line}: ${e.message}`);
      c.pending.push({ key: f.key, sql: f.sql, fingerprint: fp });
    }
    for (const key of ledger.keys()) {
      if (onDisk.has(key)) continue;
      c.missing.push(key);
      if (!allowMissing) result.problems.push(`${name} ${key}: recorded in the ledger but missing on disk (use --allow-missing to accept)`);
    }
    result.catalogs.push(c);
  }
  return result;
}

const totals = (r) => ({
  pending: r.catalogs.reduce((n, c) => n + c.pending.length, 0),
  skipped: r.catalogs.reduce((n, c) => n + c.skipped.length, 0),
  upToDate: r.catalogs.reduce((n, c) => n + c.upToDate, 0),
});

function report(log, r) {
  for (const c of r.catalogs) for (const s of c.skipped) log.info('db-deploy.skip', `${c.catalog} ${s.key}: ${s.reason}`, { catalog: c.catalog, key: s.key, reason: s.reason });
  for (const c of r.catalogs) for (const k of c.missing) log.warn('db-deploy.missing', `${c.catalog} ${k}: in the ledger, not on disk`, { catalog: c.catalog, key: k });
  for (const p of r.problems) log.error('db-deploy.problem', p);
}

function refuse(r, what) {
  return new DeployError(`${what} refused: ${r.problems.length} problem(s), first: ${r.problems[0]}`, r.problems);
}

/** List what apply would do. Same refusals as apply; changes nothing. */
export function plan(config, engine, log, opts) {
  return log.action('db-deploy.plan', async () => {
    const r = await inspect(config, engine, opts);
    report(log, r);
    if (r.problems.length) throw refuse(r, 'plan');
    for (const c of r.catalogs) for (const f of c.pending) log.info('db-deploy.would-apply', `${c.catalog} ${f.key}`, { catalog: c.catalog, key: f.key });
    const t = totals(r);
    log.info('db-deploy.summary', t.pending ? `${t.pending} file(s) to apply, ${t.skipped} skipped, ${t.upToDate} already applied` : `nothing to apply: 0 files to apply, ${t.skipped} skipped, ${t.upToDate} already applied`, t);
    return { ...r, ...t };
  });
}

/** Apply pending files in order, one transaction each. Stops at the first failure. */
export function apply(config, engine, log, opts) {
  return log.action('db-deploy.apply', async () => {
    const r = await inspect(config, engine, opts);
    report(log, r);
    if (r.problems.length) throw refuse(r, 'apply');
    let applied = 0;
    for (const c of r.catalogs) {
      if (!c.pending.length) continue;
      await engine.ensureLedger(c.catalog);
      for (const f of c.pending) {
        try {
          await log.action('db-deploy.file', () => engine.applyFile(c.catalog, { key: f.key, sql: f.sql, fingerprint: f.fingerprint, toolVersion: VERSION }), { catalog: c.catalog, key: f.key });
        } catch (err) {
          throw new DeployError(`${c.catalog} ${f.key} failed and was rolled back; run stopped after ${applied} applied file(s): ${err.message}`, [`${c.catalog} ${f.key}: ${err.message}`]);
        }
        applied += 1;
      }
    }
    const t = totals(r);
    log.info('db-deploy.summary', applied ? `${applied} file(s) applied, ${t.skipped} skipped, ${t.upToDate} already applied` : `nothing to apply: 0 files applied, ${t.skipped} skipped, ${t.upToDate} already applied`, { ...t, applied });
    return { ...r, ...t, applied };
  });
}

/** Compare ledger and disk: edited files, missing files, files not yet applied. Any difference fails. */
export function verify(config, engine, log, opts) {
  return log.action('db-deploy.verify', async () => {
    const r = await inspect(config, engine, { ...opts, allowMissing: false });
    report(log, r);
    const extra = r.catalogs.flatMap((c) => c.pending.map((f) => `${c.catalog} ${f.key}: on disk, not applied yet`));
    for (const x of extra) log.error('db-deploy.extra', x);
    const problems = [...r.problems, ...extra];
    if (problems.length) throw new DeployError(`verify found ${problems.length} difference(s), first: ${problems[0]}`, problems);
    log.info('db-deploy.summary', `ledger and disk match: ${totals(r).upToDate} file(s) verified`, totals(r));
    return { ...r, ...totals(r) };
  });
}
