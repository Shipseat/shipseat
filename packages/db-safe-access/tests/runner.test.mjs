import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { runGuarded, GuardError } from '../src/runner.mjs';
import { createEngine } from '../src/engines/memory.mjs';

const capture = () => {
  const lines = [];
  return { lines, log: createLogger({ repo: 't', component: 'db-safe-access', stream: { write: (s) => lines.push(JSON.parse(s)) } }) };
};
const tmp = () => mkdtempSync(join(tmpdir(), 'dsa-runner-'));
const rejectsWith = (p, kind) => assert.rejects(p, (e) => e instanceof GuardError && e.kind === kind, `expected GuardError ${kind}`);
const noKill = { killSwitchFile: join(tmpdir(), 'dsa-no-such-kill-file') };

describe('row cap', () => {
  test('under the cap: all rows, truncated false', async () => {
    const r = await runGuarded('select * from orders', { engine: createEngine(), policy: { ...noKill, maxRows: 100 } });
    assert.equal(r.rowCount, 8);
    assert.equal(r.truncated, false);
    assert.equal(r.maxRows, 100);
  });

  test('over the cap: truncated, rows cut, cap reported', async () => {
    const r = await runGuarded('select * from orders', { engine: createEngine(), policy: { ...noKill, maxRows: 3 } });
    assert.equal(r.rows.length, 3);
    assert.equal(r.truncated, true);
    assert.equal(r.maxRows, 3);
  });

  test('exactly at the cap is not truncated', async () => {
    const r = await runGuarded('select * from orders', { engine: createEngine(), policy: { ...noKill, maxRows: 8 } });
    assert.equal(r.truncated, false);
  });

  test('a per-call maxRows lowers the cap but cannot raise it', async () => {
    const engine = createEngine();
    assert.equal((await runGuarded('select * from orders', { engine, policy: { ...noKill, maxRows: 5 }, maxRows: 2 })).rows.length, 2);
    assert.equal((await runGuarded('select * from orders', { engine, policy: { ...noKill, maxRows: 5 }, maxRows: 50 })).rows.length, 5);
  });

  test('an engine that ignores maxRows is still cut to the cap', async () => {
    const engine = { query: async () => ({ columns: ['n'], rows: Array.from({ length: 50 }, (_, n) => ({ n })) }) };
    const r = await runGuarded('select 1', { engine, policy: { ...noKill, maxRows: 4 } });
    assert.equal(r.rows.length, 4);
    assert.equal(r.truncated, true);
  });
});

describe('time limit', () => {
  test('a slow query is aborted at timeoutMs, the engine sees the abort, and the slot is freed', async () => {
    let aborted = false;
    const engine = {
      query: (sql, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); })),
    };
    const { lines, log } = capture();
    await rejectsWith(runGuarded('select 1', { engine, policy: { ...noKill, timeoutMs: 30 }, log }), 'timeout');
    assert.equal(aborted, true);
    const line = lines.find((l) => l.event === 'query.allow');
    assert.equal(line.outcome, 'timeout');
    // the slot is free again
    assert.equal((await runGuarded('select * from orders', { engine: createEngine(), policy: noKill })).rowCount, 8);
  });

  test('the timeout is passed to the engine', async () => {
    let seen;
    const engine = { query: async (sql, o) => { seen = o; return { columns: [], rows: [] }; } };
    await runGuarded('select 1', { engine, policy: { ...noKill, timeoutMs: 1234, maxRows: 7 } });
    assert.equal(seen.timeoutMs, 1234);
    assert.equal(seen.maxRows, 8);
    assert.ok(seen.signal instanceof AbortSignal);
  });

  test('an engine that ignores the abort and fails late does not crash the process', async () => {
    const engine = { query: () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 60)) };
    await rejectsWith(runGuarded('select 1', { engine, policy: { ...noKill, timeoutMs: 10 } }), 'timeout');
    await new Promise((r) => setTimeout(r, 100));
  });

  test('an engine failure is wrapped with its message', async () => {
    const engine = { query: async () => { throw new Error('connection refused'); } };
    await assert.rejects(runGuarded('select 1', { engine, policy: noKill }), (e) => e.kind === 'engine' && /connection refused/.test(e.message));
  });
});

describe('concurrency', () => {
  const slowEngine = (ms) => createEngine({ engineOptions: { delayMs: ms } });

  test('at most maxConcurrent queries run at once; the others wait', async () => {
    const engine = slowEngine(30);
    const policy = { ...noKill, maxConcurrent: 2, queueTimeoutMs: 2000 };
    const results = await Promise.all(Array.from({ length: 5 }, () => runGuarded('select * from orders', { engine, policy })));
    assert.equal(results.length, 5);
    assert.equal(engine.stats.peak, 2);
    assert.equal(engine.stats.calls, 5);
  });

  test('default is one at a time', async () => {
    const engine = slowEngine(20);
    await Promise.all([1, 2, 3].map(() => runGuarded('select * from orders', { engine, policy: { ...noKill, queueTimeoutMs: 2000 } })));
    assert.equal(engine.stats.peak, 1);
  });

  test('a caller that waits longer than queueTimeoutMs fails, and the running query is unaffected', async () => {
    const engine = slowEngine(150);
    const { lines, log } = capture();
    const policy = { ...noKill, maxConcurrent: 1, queueTimeoutMs: 20 };
    const first = runGuarded('select * from orders', { engine, policy, log });
    const second = runGuarded('select * from customers', { engine, policy, log });
    await assert.rejects(second, (e) => e.kind === 'queue-timeout' && /20 ms/.test(e.message) && /limit 1/.test(e.message));
    assert.equal((await first).rowCount, 8);
    assert.equal(engine.stats.calls, 1);
    assert.ok(lines.some((l) => l.event === 'query.deny' && l.rule === 'queue-timeout'));
  });

  test('a failed query releases its slot', async () => {
    const engine = { query: async () => { throw new Error('boom'); } };
    const policy = { ...noKill, maxConcurrent: 1, queueTimeoutMs: 100 };
    for (let i = 0; i < 3; i += 1) await assert.rejects(runGuarded('select 1', { engine, policy }), /boom/);
  });
});

describe('kill switch', () => {
  test('a file stops every query before the engine is touched', async () => {
    const dir = tmp();
    try {
      const killSwitchFile = join(dir, 'STOP');
      writeFileSync(killSwitchFile, '');
      const engine = createEngine();
      const { lines, log } = capture();
      await rejectsWith(runGuarded('select 1', { engine, policy: { killSwitchFile }, log }), 'kill-switch');
      assert.equal(engine.stats.calls, 0);
      assert.equal(lines[0].event, 'query.deny');
      assert.equal(lines[0].rule, 'kill-switch');
      assert.match(lines[0].message, /STOP/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('the environment variable "1" stops queries; other values do not', async () => {
    const engine = createEngine();
    const policy = { ...noKill, killSwitchEnv: 'MY_KILL' };
    await rejectsWith(runGuarded('select * from orders', { engine, policy, env: { MY_KILL: '1' } }), 'kill-switch');
    assert.equal(engine.stats.calls, 0);
    assert.equal((await runGuarded('select * from orders', { engine, policy, env: { MY_KILL: '0' } })).rowCount, 8);
    assert.equal((await runGuarded('select * from orders', { engine, policy, env: {} })).rowCount, 8);
  });

  test('it is read on every query, so it works mid-run', async () => {
    const dir = tmp();
    try {
      const policy = { killSwitchFile: join(dir, 'STOP') };
      const engine = createEngine();
      await runGuarded('select * from orders', { engine, policy });
      writeFileSync(policy.killSwitchFile, '');
      await rejectsWith(runGuarded('select * from orders', { engine, policy }), 'kill-switch');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('audit', () => {
  const SECRET_SQL = "SELECT count(*) FROM orders WHERE status = 'open' /* marker-xyz */";

  test('an allowed query logs query.allow with a hash, rows and duration, and never the SQL', async () => {
    const { lines, log } = capture();
    await runGuarded(SECRET_SQL, { engine: createEngine(), policy: noKill, log });
    assert.equal(lines.length, 1);
    const l = lines[0];
    assert.equal(l.event, 'query.allow');
    assert.match(l.sqlSha256, /^[0-9a-f]{64}$/);
    assert.equal(l.rows, 1);
    assert.equal(l.outcome, 'ok');
    assert.equal(typeof l.durationMs, 'number');
    assert.ok(!JSON.stringify(l).includes('marker-xyz'));
    assert.ok(!('sql' in l));
  });

  test('a denied query logs query.deny with the rule and never the SQL', async () => {
    const { lines, log } = capture();
    await rejectsWith(runGuarded("DELETE FROM orders /* marker-xyz */", { engine: createEngine(), policy: noKill, log }), 'denied');
    assert.equal(lines.length, 1);
    assert.equal(lines[0].event, 'query.deny');
    assert.equal(lines[0].rule, 'not-select');
    assert.ok(!JSON.stringify(lines[0]).includes('marker-xyz'));
  });

  test('a denied query never reaches the engine', async () => {
    const engine = createEngine();
    await rejectsWith(runGuarded('SELECT 1; SELECT 2', { engine, policy: noKill }), 'denied');
    assert.equal(engine.stats.calls, 0);
  });

  test('logSql true adds the SQL text', async () => {
    const { lines, log } = capture();
    await runGuarded(SECRET_SQL, { engine: createEngine(), policy: { ...noKill, logSql: true }, log });
    assert.ok(lines[0].sql.includes('marker-xyz'));
  });

  test('the hash is the same for the same SQL and differs for different SQL', async () => {
    const { lines, log } = capture();
    const engine = createEngine();
    await runGuarded('select * from orders', { engine, policy: noKill, log });
    await runGuarded('select * from orders', { engine, policy: noKill, log });
    await runGuarded('select * from customers', { engine, policy: noKill, log });
    assert.equal(lines[0].sqlSha256, lines[1].sqlSha256);
    assert.notEqual(lines[0].sqlSha256, lines[2].sqlSha256);
  });

  test('a failing query logs one error line with outcome error', async () => {
    const { lines, log } = capture();
    await assert.rejects(runGuarded('select * from nope', { engine: createEngine(), policy: noKill, log }));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].level, 'error');
    assert.equal(lines[0].outcome, 'error');
  });
});
