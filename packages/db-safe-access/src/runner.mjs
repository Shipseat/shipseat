// Guarded query runner: kill switch, static guard, concurrency limit, row cap, time limit, audit log.
import { createLogger } from '@shipseat/log';
import { DEFAULTS, killSwitchReason } from './config.mjs';
import { checkSql, sha256 } from './guard.mjs';

/** Error with a machine-readable kind: denied, kill-switch, queue-timeout, timeout, engine. */
export class GuardError extends Error {
  constructor(kind, message, { rule } = {}) {
    super(message);
    this.name = 'GuardError';
    this.kind = kind;
    this.rule = rule ?? kind;
  }
}

/** In-process counting semaphore with a wait timeout. */
class Semaphore {
  #active = 0;
  #waiters = [];

  acquire(limit, waitMs) {
    if (this.#active < limit) { this.#active += 1; return Promise.resolve(this.#releaser()); }
    return new Promise((resolve, reject) => {
      const w = { limit, resolve };
      w.timer = setTimeout(() => {
        this.#waiters = this.#waiters.filter((x) => x !== w);
        reject(new GuardError('queue-timeout', `waited ${waitMs} ms for a free query slot (limit ${limit})`));
      }, waitMs);
      this.#waiters.push(w);
    });
  }

  #releaser() {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.#active -= 1;
      while (this.#waiters.length && this.#active < this.#waiters[0].limit) {
        const w = this.#waiters.shift();
        clearTimeout(w.timer);
        this.#active += 1;
        w.resolve(this.#releaser());
      }
    };
  }
}

const semaphores = new WeakMap();
const semaphoreFor = (engine) => {
  if (!semaphores.has(engine)) semaphores.set(engine, new Semaphore());
  return semaphores.get(engine);
};
const silentLog = () => createLogger({ repo: 'shipseat', component: 'db-safe-access', stream: null });

async function queryWithDeadline(engine, sql, maxRows, timeoutMs) {
  const ac = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { ac.abort(); reject(new GuardError('timeout', `query exceeded ${timeoutMs} ms`)); }, timeoutMs);
  });
  const call = (async () => engine.query(sql, { maxRows: maxRows + 1, timeoutMs, signal: ac.signal }))();
  call.catch(() => {}); // a late failure after the deadline must not become an unhandled rejection
  try { return await Promise.race([call, deadline]); } finally { clearTimeout(timer); }
}

/**
 * Run one SQL string through every guard, then the engine.
 * Resolves { columns, rows, rowCount, truncated, maxRows, durationMs }. Rejects with GuardError.
 * Logs exactly one event per attempt: query.deny (refused or never ran) or query.allow (ran; outcome ok, timeout or error).
 * @param {string} sql
 * @param {{engine: object, policy?: object, log?: object, env?: object, maxRows?: number}} opts maxRows can lower the policy cap, never raise it.
 */
export async function runGuarded(sql, { engine, policy = {}, log = silentLog(), env = process.env, maxRows } = {}) {
  const p = { ...DEFAULTS, ...policy };
  const cap = Math.min(p.maxRows, maxRows ?? p.maxRows);
  const t0 = Date.now();
  const base = { sqlSha256: sha256(sql), ...(p.logSql ? { sql } : {}) };
  const refuse = (kind, message, rule) => {
    log.warn('query.deny', message, { ...base, rule, durationMs: Date.now() - t0 });
    return new GuardError(kind, message, { rule });
  };

  const killed = killSwitchReason(p, env);
  if (killed) throw refuse('kill-switch', killed, 'kill-switch');
  const verdict = checkSql(sql, p);
  if (!verdict.ok) throw refuse('denied', verdict.reason, verdict.rule);

  let release;
  try { release = await semaphoreFor(engine).acquire(p.maxConcurrent, p.queueTimeoutMs); } catch (err) { throw refuse(err.kind, err.message, err.rule); }
  const tRun = Date.now();
  try {
    const res = await queryWithDeadline(engine, sql, cap, p.timeoutMs);
    const rows = res.rows.slice(0, cap);
    const out = { columns: res.columns, rows, rowCount: rows.length, truncated: res.rows.length > cap, maxRows: cap, durationMs: Date.now() - tRun };
    log.info('query.allow', 'query ran', { ...base, outcome: 'ok', rows: out.rowCount, truncated: out.truncated, durationMs: out.durationMs });
    return out;
  } catch (err) {
    const guardErr = err instanceof GuardError ? err : new GuardError('engine', `engine failed: ${err?.message ?? err}`);
    log.error('query.allow', guardErr.message, { ...base, outcome: guardErr.kind === 'timeout' ? 'timeout' : 'error', rows: 0, durationMs: Date.now() - tRun });
    throw guardErr;
  } finally {
    release();
  }
}
