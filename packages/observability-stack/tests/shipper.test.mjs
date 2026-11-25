import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { buildPushBody, loadState, pushToLoki, ship, shipOnce, smoke } from '../src/shipper.mjs';
import { collectLogger, contractLine, fakeLoki, jsonl, workspace } from './helpers.mjs';

const fast = { backoffMs: 1, sleep: async () => {} };

async function setup(opts = {}, extra = {}) {
  const loki = await fakeLoki(opts);
  const ws = workspace({ lokiUrl: loki.url, ...extra });
  return { loki, ...ws, run: (o = {}) => shipOnce({ config: ws.config, log: collectLogger().log, ...fast, ...o }) };
}

test('ships valid lines with exactly the labels repo, component, level', async () => {
  const t = await setup();
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine(), contractLine({ level: 'error', event: 'order.ship.fail' })));
  const r = await t.run();
  assert.equal(r.shipped, 2);
  const streams = t.loki.pushes[0].body.streams;
  assert.equal(streams.length, 2);
  for (const s of streams) assert.deepEqual(Object.keys(s.stream).sort(), ['component', 'level', 'repo']);
  assert.deepEqual(streams.map((s) => s.stream.level).sort(), ['error', 'info']);
  const [ns, line] = streams[0].values[0];
  assert.equal(ns, String(Date.parse('2026-01-02T03:04:05.678Z') * 1_000_000));
  assert.equal(JSON.parse(line).runId, 'run-1', 'runId stays in the line');
  await t.loki.close();
});

test('batches by batchSize', async () => {
  const t = await setup({}, { batchSize: 2 });
  writeFileSync(t.logFile('a.jsonl'), jsonl(...Array.from({ length: 5 }, (_, i) => contractLine({ runId: `r${i}` }))));
  const r = await t.run();
  assert.equal(r.shipped, 5);
  assert.equal(r.batches, 3);
  assert.deepEqual(t.loki.pushes.map((p) => p.body.streams.reduce((n, s) => n + s.values.length, 0)), [2, 2, 1]);
  await t.loki.close();
});

test('invalid lines are dropped, counted and logged without their content', async () => {
  const t = await setup();
  const secretish = 'not json at all password=hunter2';
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine(), secretish, { protocol: 1, level: 'info' }, contractLine({ level: 'loud' }), '', contractLine({ runId: 'r2' })));
  const c = collectLogger();
  const r = await shipOnce({ config: t.config, log: c.log, ...fast });
  assert.equal(r.shipped, 2);
  assert.equal(r.dropped, 3);
  const warn = c.lines.find((l) => l.event === 'ship.dropped');
  assert.equal(warn.dropped, 3);
  assert.ok(!JSON.stringify(c.lines).includes('hunter2'));
  await t.loki.close();
});

test('offsets persist: a rerun ships nothing, appended lines ship once', async () => {
  const t = await setup();
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine(), contractLine({ runId: 'r2' })));
  assert.equal((await t.run()).shipped, 2);
  assert.equal((await t.run()).shipped, 0);
  assert.equal(t.loki.pushes.length, 1);
  appendFileSync(t.logFile('a.jsonl'), jsonl(contractLine({ runId: 'r3' })));
  assert.equal((await t.run()).shipped, 1);
  assert.equal(t.loki.lines().length, 3);
  assert.equal(new Set(t.loki.lines()).size, 3, 'no duplicates');
  assert.equal(loadState(t.config.stateFile).files['a.jsonl'].offset, readFileSync(t.logFile('a.jsonl')).length);
  await t.loki.close();
});

test('a partial last line waits for its newline', async () => {
  const t = await setup();
  const full = JSON.stringify(contractLine({ runId: 'late' }));
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine()) + full.slice(0, 20));
  assert.equal((await t.run()).shipped, 1);
  appendFileSync(t.logFile('a.jsonl'), full.slice(20) + '\n');
  assert.equal((await t.run()).shipped, 1);
  assert.equal(t.loki.lines().length, 2);
  await t.loki.close();
});

test('truncation resets the offset and ships the new content', async () => {
  const t = await setup();
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine({ runId: 'old1' }), contractLine({ runId: 'old2' }), contractLine({ runId: 'old3' })));
  await t.run();
  truncateSync(t.logFile('a.jsonl'), 0);
  appendFileSync(t.logFile('a.jsonl'), jsonl(contractLine({ runId: 'new1' })));
  const c = collectLogger();
  const r = await shipOnce({ config: t.config, log: c.log, ...fast });
  assert.equal(r.shipped, 1);
  assert.ok(c.events().includes('ship.reset'));
  assert.ok(t.loki.lines().at(-1).includes('new1'));
  await t.loki.close();
});

test('a replaced file that is larger than the old offset is detected too', async () => {
  const t = await setup();
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine({ runId: 'old' })));
  await t.run();
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine({ ts: '2026-02-02T00:00:00.000Z', runId: 'brand-new-1' }), contractLine({ ts: '2026-02-02T00:00:01.000Z', runId: 'brand-new-2' })));
  assert.equal((await t.run()).shipped, 2);
  await t.loki.close();
});

test('429 then success retries without loss or duplication', async () => {
  const t = await setup({ statuses: [429, 503] });
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine(), contractLine({ runId: 'r2' })));
  const r = await t.run();
  assert.equal(r.shipped, 2);
  assert.equal(r.retries, 2);
  assert.deepEqual(t.loki.pushes.map((p) => p.status), [429, 503, 204]);
  assert.equal(t.loki.lines().length, 2);
  await t.loki.close();
});

test('5xx exhausted leaves the offset unchanged and a later run ships everything', async () => {
  const t = await setup({ statuses: [500, 500, 500] });
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine(), contractLine({ runId: 'r2' })));
  await assert.rejects(t.run({ retries: 2 }), /a\.jsonl.*500.*gave up after 3 attempts/);
  assert.equal(loadState(t.config.stateFile).files['a.jsonl'], undefined);
  t.loki.pushes.length = 0;
  const r = await t.run();
  assert.equal(r.shipped, 2);
  assert.equal(t.loki.lines().length, 2);
  await t.loki.close();
});

test('a failed later batch keeps the offset of the last successful batch', async () => {
  const t = await setup({ statuses: [204, 500, 500] }, { batchSize: 1 });
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine({ runId: 'r1' }), contractLine({ runId: 'r2' }), contractLine({ runId: 'r3' })));
  await assert.rejects(t.run({ retries: 1 }), /gave up/);
  const first = JSON.stringify(contractLine({ runId: 'r1' })).length + 1;
  assert.equal(loadState(t.config.stateFile).files['a.jsonl'].offset, first);
  t.loki.pushes.length = 0;
  t.loki.stored.length = 0;
  assert.equal((await t.run()).shipped, 2);
  assert.ok(!t.loki.lines().some((l) => l.includes('"r1"')), 'r1 not shipped twice');
  await t.loki.close();
});

test('a 4xx rejection is not retried', async () => {
  const t = await setup({ statuses: [400] });
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine()));
  await assert.rejects(t.run(), /rejected the push.*400/);
  assert.equal(t.loki.pushes.length, 1);
  await t.loki.close();
});

test('one failing file does not stop the others, and the failure names the file', async () => {
  const t = await setup({ statuses: [400] });
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine()));
  writeFileSync(t.logFile('b.jsonl'), jsonl(contractLine({ runId: 'rb' })));
  await assert.rejects(t.run(), (err) => /a\.jsonl/.test(err.message) && !/b\.jsonl/.test(err.message) && err.total.shipped === 1);
  assert.equal(loadState(t.config.stateFile).files['b.jsonl'].offset > 0, true);
  await t.loki.close();
});

test('network failure is retried then reported with the URL', async () => {
  const ws = workspace({ lokiUrl: 'http://127.0.0.1:1' });
  writeFileSync(ws.logFile('a.jsonl'), jsonl(contractLine()));
  await assert.rejects(shipOnce({ config: ws.config, log: collectLogger().log, retries: 1, ...fast }), /127\.0\.0\.1:1.*gave up after 2 attempts/);
});

test('only *.jsonl files are read and a missing log directory is not an error', async () => {
  const t = await setup();
  writeFileSync(t.logFile('notes.txt'), jsonl(contractLine()));
  assert.equal((await t.run()).files, 0);
  const c = collectLogger();
  const r = await shipOnce({ config: { ...t.config, logDir: `${t.dir}/nope` }, log: c.log });
  assert.equal(r.shipped, 0);
  assert.ok(c.events().includes('ship.nodir'));
  await t.loki.close();
});

test('a corrupt state file is an error that names the file', async () => {
  const t = await setup();
  writeFileSync(t.config.stateFile, '{nope');
  await assert.rejects(t.run(), /state file .*state\.json is unreadable/);
  await t.loki.close();
});

test('ship --once logs when there is nothing new', async () => {
  const t = await setup();
  const c = collectLogger();
  await ship({ config: t.config, log: c.log, once: true, ...fast });
  assert.ok(c.events().includes('ship.nothing'));
  await t.loki.close();
});

test('poll mode keeps going after a failed pass and stops on abort', async () => {
  const t = await setup({ statuses: [400] });
  writeFileSync(t.logFile('a.jsonl'), jsonl(contractLine()));
  const ac = new AbortController();
  let sleeps = 0;
  const c = collectLogger();
  await ship({ config: t.config, log: c.log, signal: ac.signal, backoffMs: 1, sleep: async () => { sleeps += 1; if (sleeps >= 2) ac.abort(); } });
  assert.ok(c.events().includes('ship.pass.fail'));
  assert.equal(t.loki.lines().length, 1, 'second pass shipped it');
  await t.loki.close();
});

test('buildPushBody groups by label set and uses nanosecond strings', () => {
  const entries = [contractLine(), contractLine(), contractLine({ component: 'billing' })].map((line) => ({ line, text: JSON.stringify(line) }));
  const body = buildPushBody(entries);
  assert.equal(body.streams.length, 2);
  assert.equal(body.streams[0].values.length, 2);
});

test('pushToLoki succeeds on first try with zero retries', async () => {
  const loki = await fakeLoki();
  assert.equal(await pushToLoki({ lokiUrl: loki.url + '/', body: { streams: [] }, ...fast }), 0);
  await loki.close();
});

test('smoke ships a marker through the shipper and finds it again', async () => {
  const loki = await fakeLoki({ readyAfter: 2 });
  const { config } = workspace({ lokiUrl: loki.url });
  const r = await smoke({ config, log: collectLogger().log, sleep: async () => {}, timeoutSeconds: 5 });
  assert.match(r.marker, /^smoke-/);
  assert.equal(loki.pushes.length, 1);
  assert.deepEqual(Object.keys(loki.pushes[0].body.streams[0].stream).sort(), ['component', 'level', 'repo']);
  await loki.close();
});

test('smoke fails when Loki never becomes ready', async () => {
  const loki = await fakeLoki({ readyAfter: 1000 });
  const { config } = workspace({ lokiUrl: loki.url });
  await assert.rejects(smoke({ config, log: collectLogger().log, sleep: async () => {}, pollMs: 1, timeoutSeconds: 0.05 }), /Loki readiness not satisfied/);
  await loki.close();
});

test('smoke fails when the marker cannot be queried back', async () => {
  const loki = await fakeLoki();
  const { config } = workspace({ lokiUrl: loki.url });
  const fetchFn = (url, init) => (String(url).includes('query_range') ? Promise.resolve(new Response(JSON.stringify({ data: { result: [] } }), { status: 200 })) : fetch(url, init));
  await assert.rejects(smoke({ config, log: collectLogger().log, fetchFn, sleep: async () => {}, pollMs: 1, timeoutSeconds: 0.05 }), /smoke marker query not satisfied/);
  await loki.close();
});
