// The hand-off workflow: validate a checks file, guard every query first, run, write a results file.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { redact } from '@shipseat/log';
import { checkSql, sha256 } from './guard.mjs';
import { killSwitchReason } from './config.mjs';
import { runGuarded } from './runner.mjs';

export const RESULTS_PROTOCOL = 1;
const MAX_CHECKS_BYTES = 1_000_000;
const ID = /^[A-Za-z0-9._-]{1,64}$/;
const TOP_KEYS = ['name', 'purpose', 'queries'];
const QUERY_KEYS = ['id', 'sql', 'maxRows'];

/** Raised when a checks file is malformed or any query is refused. Nothing ran. */
export class ChecksError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = 'ChecksError';
    this.problems = problems;
  }
}

/**
 * Shape errors for a parsed checks file; empty means valid.
 * @param {unknown} c
 */
export function validateChecks(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['checks file must be a JSON object'];
  const e = Object.keys(c).filter((k) => !TOP_KEYS.includes(k)).map((k) => `unknown field ${k}`);
  if (!ID.test(c.name ?? '')) e.push('name must be 1-64 chars: letters, digits, . _ - (it becomes part of the results file name)');
  if (typeof c.purpose !== 'string' || !c.purpose.trim()) e.push('purpose must say why these queries are needed');
  if (!Array.isArray(c.queries) || !c.queries.length) return [...e, 'queries must be a non-empty array'];
  const seen = new Set();
  c.queries.forEach((q, i) => {
    const w = `queries[${i}]${typeof q?.id === 'string' ? ` (${q.id})` : ''}`;
    if (!q || typeof q !== 'object' || Array.isArray(q)) { e.push(`${w}: must be an object`); return; }
    e.push(...Object.keys(q).filter((k) => !QUERY_KEYS.includes(k)).map((k) => `${w}: unknown field ${k}`));
    if (!ID.test(q.id ?? '')) e.push(`${w}: id must be 1-64 chars: letters, digits, . _ -`);
    else if (seen.has(q.id)) e.push(`${w}: duplicate id ${q.id}`);
    else seen.add(q.id);
    if (typeof q.sql !== 'string' || !q.sql.trim()) e.push(`${w}: sql must be a non-empty string`);
    if (q.maxRows !== undefined && (!Number.isInteger(q.maxRows) || q.maxRows < 1)) e.push(`${w}: maxRows must be a positive integer`);
  });
  return e;
}

/** Read and parse a checks file. Errors name the file. */
export function readChecks(file) {
  let text;
  try {
    if (statSync(file).size > MAX_CHECKS_BYTES) throw new Error(`larger than ${MAX_CHECKS_BYTES} bytes`);
    text = readFileSync(file, 'utf8');
  } catch (err) { throw new ChecksError(`checks file ${file}: ${err.message}`); }
  let parsed;
  try { parsed = JSON.parse(text); } catch (err) { throw new ChecksError(`checks file ${file}: not valid JSON (${err.message})`); }
  const problems = validateChecks(parsed);
  if (problems.length) throw new ChecksError(`checks file ${file}: ${problems.length} problem(s)`, problems);
  return parsed;
}

/**
 * Run a checks file. Every query is validated before any runs; one refused query stops the whole run.
 * Queries then run one at a time. A query that fails at run time is recorded and the rest continue.
 * Writes <resultsDir>/<name>.<timestamp>.json (no credentials, no SQL text, only its hash).
 * Returns { resultsFile, results, failed }.
 * @param {string} file path to the checks file
 * @param {{engine: object, policy: object, log: object, env?: object, now?: () => Date}} ctx
 */
export async function runChecks(file, { engine, policy, log, env = process.env, now = () => new Date() }) {
  const checks = readChecks(file);
  const killed = killSwitchReason(policy, env);
  if (killed) throw new ChecksError(`${file}: ${killed}`, [killed]);
  const refused = checks.queries.map((q) => ({ q, v: checkSql(q.sql, policy) })).filter((x) => !x.v.ok);
  if (refused.length) {
    for (const { q, v } of refused) log.warn('checks.deny', `${file} ${q.id}: ${v.reason}`, { checks: checks.name, queryId: q.id, rule: v.rule, sqlSha256: sha256(q.sql) });
    throw new ChecksError(`${file}: ${refused.length} query(ies) refused, nothing was run`, refused.map(({ q, v }) => `${q.id}: ${v.reason} (${v.rule})`));
  }

  const startedAt = now().toISOString();
  const results = [];
  for (const q of checks.queries) {
    const entry = { id: q.id, sqlSha256: sha256(q.sql) };
    try {
      const r = await runGuarded(q.sql, { engine, policy, log, env, maxRows: q.maxRows });
      results.push({ ...entry, ok: true, columns: r.columns, rows: r.rows, rowCount: r.rowCount, truncated: r.truncated, maxRows: r.maxRows, durationMs: r.durationMs });
    } catch (err) {
      results.push({ ...entry, ok: false, error: redact(err.message), errorKind: err.kind ?? 'engine' });
    }
  }
  const finishedAt = now().toISOString();
  const resultsFile = join(policy.resultsDir, `${checks.name}.${finishedAt.replace(/[:.]/g, '-')}.json`);
  mkdirSync(policy.resultsDir, { recursive: true });
  const doc = { protocol: RESULTS_PROTOCOL, name: checks.name, purpose: checks.purpose, checksFile: basename(file), startedAt, finishedAt, results };
  writeFileSync(resultsFile, `${JSON.stringify(doc, null, 2)}\n`);
  return { resultsFile, results, failed: results.filter((r) => !r.ok).length };
}
