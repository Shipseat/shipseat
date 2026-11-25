import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { validateChecks, readChecks, runChecks, ChecksError } from '../src/checks.mjs';
import { createEngine } from '../src/engines/memory.mjs';

const good = () => ({ name: 'shop', purpose: 'count things', queries: [{ id: 'a', sql: 'select count(*) from orders' }, { id: 'b', sql: 'select * from customers', maxRows: 2 }] });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dsa-checks-'));
  const lines = [];
  const log = createLogger({ repo: 't', component: 'db-safe-access', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const policy = { maxRows: 100, timeoutMs: 2000, maxConcurrent: 1, queueTimeoutMs: 1000, denyKeywords: [], killSwitchFile: join(dir, 'STOP'), killSwitchEnv: 'DSA_TEST_KILL', logSql: false, resultsDir: join(dir, 'results') };
  const write = (obj, name = 'checks.json') => { const f = join(dir, name); writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); return f; };
  return { dir, lines, log, policy, write, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe('validateChecks', () => {
  test('a good file has no problems', () => assert.deepEqual(validateChecks(good()), []));

  test('bad shapes are named', () => {
    assert.match(validateChecks(null)[0], /JSON object/);
    assert.match(validateChecks([])[0], /JSON object/);
    assert.ok(validateChecks({ ...good(), name: 'bad name!' }).some((e) => /name must/.test(e)));
    assert.ok(validateChecks({ ...good(), name: '../escape' }).some((e) => /name must/.test(e)));
    assert.ok(validateChecks({ ...good(), purpose: ' ' }).some((e) => /purpose/.test(e)));
    assert.ok(validateChecks({ ...good(), queries: [] }).some((e) => /non-empty array/.test(e)));
    assert.ok(validateChecks({ ...good(), queries: 'x' }).some((e) => /non-empty array/.test(e)));
    assert.ok(validateChecks({ ...good(), extra: 1 }).some((e) => /unknown field extra/.test(e)));
    assert.ok(validateChecks({ ...good(), queries: [{ id: 'a', sql: '' }] }).some((e) => /queries\[0\] \(a\): sql/.test(e)));
    assert.ok(validateChecks({ ...good(), queries: [{ id: 'a b', sql: 'select 1' }] }).some((e) => /id must/.test(e)));
    assert.ok(validateChecks({ ...good(), queries: [{ id: 'a', sql: 'select 1', maxRows: 0 }] }).some((e) => /maxRows/.test(e)));
    assert.ok(validateChecks({ ...good(), queries: [{ id: 'a', sql: 'select 1', maxRows: 1.5 }] }).some((e) => /maxRows/.test(e)));
    assert.ok(validateChecks({ ...good(), queries: [{ id: 'a', sql: 'select 1', timeout: 5 }] }).some((e) => /unknown field timeout/.test(e)));
    assert.ok(validateChecks({ ...good(), queries: ['select 1'] }).some((e) => /must be an object/.test(e)));
  });

  test('duplicate ids are named', () => {
    const c = good();
    c.queries[1].id = 'a';
    assert.ok(validateChecks(c).some((e) => /duplicate id a/.test(e)));
  });
});

describe('readChecks', () => {
  test('errors name the file: missing, not JSON, wrong shape', () => {
    const t = setup();
    try {
      assert.throws(() => readChecks(join(t.dir, 'nope.json')), (e) => e instanceof ChecksError && e.message.includes('nope.json'));
      assert.throws(() => readChecks(t.write('{oops')), (e) => e.message.includes('checks.json') && /not valid JSON/.test(e.message));
      assert.throws(() => readChecks(t.write({ name: 'x' })), (e) => e.message.includes('checks.json') && e.problems.length > 0);
      assert.equal(readChecks(t.write(good())).name, 'shop');
    } finally { t.cleanup(); }
  });
});

describe('runChecks', () => {
  test('happy path writes results/<name>.<timestamp>.json with the documented shape', async () => {
    const t = setup();
    try {
      const file = t.write(good());
      const times = [new Date('2026-01-02T03:04:05.006Z'), new Date('2026-01-02T03:04:06.007Z')];
      const r = await runChecks(file, { engine: createEngine(), policy: t.policy, log: t.log, now: () => times.shift() });
      assert.equal(r.failed, 0);
      assert.ok(r.resultsFile.endsWith('shop.2026-01-02T03-04-06-007Z.json'));
      const doc = JSON.parse(readFileSync(r.resultsFile, 'utf8'));
      assert.deepEqual(Object.keys(doc), ['protocol', 'name', 'purpose', 'checksFile', 'startedAt', 'finishedAt', 'results']);
      assert.equal(doc.protocol, 1);
      assert.equal(doc.checksFile, 'checks.json');
      assert.equal(doc.startedAt, '2026-01-02T03:04:05.006Z');
      const [a, b] = doc.results;
      assert.deepEqual(Object.keys(a).sort(), ['columns', 'durationMs', 'id', 'maxRows', 'ok', 'rowCount', 'rows', 'sqlSha256', 'truncated']);
      assert.deepEqual(a.rows, [{ count: 8 }]);
      assert.equal(b.rowCount, 2);
      assert.equal(b.truncated, true);
      assert.equal(b.maxRows, 2);
    } finally { t.cleanup(); }
  });

  test('the results file holds no SQL text and no configuration', async () => {
    const t = setup();
    try {
      const c = good();
      c.queries[0].sql = "select count(*) from orders where status = 'open' /* marker-xyz */";
      const r = await runChecks(t.write(c), { engine: createEngine(), policy: { ...t.policy, engineOptions: { password: 'hunter2hunter2' } }, log: t.log });
      const text = readFileSync(r.resultsFile, 'utf8');
      assert.ok(!text.includes('marker-xyz'));
      assert.ok(!text.includes('hunter2'));
    } finally { t.cleanup(); }
  });

  test('one bad query refuses the whole file before any query runs; no results file is written', async () => {
    const t = setup();
    try {
      const c = good();
      c.queries.push({ id: 'evil', sql: 'select * from orders; drop table orders' });
      const engine = createEngine();
      await assert.rejects(runChecks(t.write(c), { engine, policy: t.policy, log: t.log }), (e) => e instanceof ChecksError && e.problems.length === 1 && /evil/.test(e.problems[0]) && /multiple-statements/.test(e.problems[0]));
      assert.equal(engine.stats.calls, 0);
      assert.equal(existsSync(t.policy.resultsDir), false);
      const deny = t.lines.find((l) => l.event === 'checks.deny');
      assert.equal(deny.queryId, 'evil');
      assert.equal(deny.rule, 'multiple-statements');
    } finally { t.cleanup(); }
  });

  test('every refused query is listed, not just the first', async () => {
    const t = setup();
    try {
      const c = good();
      c.queries = [{ id: 'one', sql: 'delete from orders' }, { id: 'two', sql: 'select 1 into x' }];
      await assert.rejects(runChecks(t.write(c), { engine: createEngine(), policy: t.policy, log: t.log }), (e) => e.problems.length === 2);
    } finally { t.cleanup(); }
  });

  test('a malformed file runs nothing', async () => {
    const t = setup();
    try {
      const engine = createEngine();
      const c = good();
      c.queries[1].id = 'a';
      await assert.rejects(runChecks(t.write(c), { engine, policy: t.policy, log: t.log }), ChecksError);
      assert.equal(engine.stats.calls, 0);
    } finally { t.cleanup(); }
  });

  test('the kill switch refuses the whole file before the engine is touched', async () => {
    const t = setup();
    try {
      writeFileSync(t.policy.killSwitchFile, '');
      const engine = createEngine();
      await assert.rejects(runChecks(t.write(good()), { engine, policy: t.policy, log: t.log }), (e) => e instanceof ChecksError && /kill switch/.test(e.message));
      assert.equal(engine.stats.calls, 0);
      assert.equal(existsSync(t.policy.resultsDir), false);
    } finally { t.cleanup(); }
  });

  test('a query that fails at run time is recorded and the rest still run', async () => {
    const t = setup();
    try {
      const c = good();
      c.queries.splice(1, 0, { id: 'broken', sql: 'select * from no_such_table' });
      const r = await runChecks(t.write(c), { engine: createEngine(), policy: t.policy, log: t.log });
      assert.equal(r.failed, 1);
      assert.deepEqual(r.results.map((x) => [x.id, x.ok]), [['a', true], ['broken', false], ['b', true]]);
      assert.match(r.results[1].error, /no_such_table/);
      assert.equal(r.results[1].errorKind, 'engine');
      assert.equal(existsSync(r.resultsFile), true);
    } finally { t.cleanup(); }
  });

  test('error text in the results file is redacted', async () => {
    const t = setup();
    try {
      const engine = { query: async () => { throw new Error('login failed for postgres://user:s3cretpass' + '@db.example.test/shop'); } };
      const r = await runChecks(t.write(good()), { engine, policy: t.policy, log: t.log });
      assert.ok(!readFileSync(r.resultsFile, 'utf8').includes('s3cretpass'));
    } finally { t.cleanup(); }
  });

  test('queries run one after another, in file order', async () => {
    const t = setup();
    try {
      const engine = createEngine({ engineOptions: { delayMs: 10 } });
      await runChecks(t.write(good()), { engine, policy: t.policy, log: t.log });
      assert.equal(engine.stats.peak, 1);
      assert.equal(readdirSync(t.policy.resultsDir).length, 1);
    } finally { t.cleanup(); }
  });
});
