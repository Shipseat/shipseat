import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { runCommand } from '../src/cli.mjs';
import { loadConfig, validateConfig, DEFAULTS, killSwitchReason } from '../src/config.mjs';

let dir;
let lines;
let log;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dsa-cli-'));
  lines = [];
  log = createLogger({ repo: 't', component: 'db-safe-access', stream: { write: (s) => lines.push(JSON.parse(s)) } });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (cmd, args, env = {}) => runCommand(cmd, args, { log, cwd: dir, env });
const events = () => lines.map((l) => l.event);
const put = (name, obj) => { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2)); };
const goodChecks = { name: 'shop', purpose: 'count', queries: [{ id: 'orders', sql: 'select count(*) from orders' }] };

describe('config', () => {
  test('defaults apply with no file; paths resolve against cwd', () => {
    const c = loadConfig(undefined, dir);
    assert.equal(c.maxRows, 1000);
    assert.equal(c.timeoutMs, 10_000);
    assert.equal(c.maxConcurrent, 1);
    assert.equal(c.resultsDir, join(dir, 'results'));
    assert.equal(c.configFile, null);
  });

  test('a file overrides single keys and its paths resolve against its own folder', () => {
    put('conf/db-safe-access.config.json', { maxRows: 5, resultsDir: 'out' });
    const c = loadConfig('conf/db-safe-access.config.json', dir);
    assert.equal(c.maxRows, 5);
    assert.equal(c.timeoutMs, DEFAULTS.timeoutMs);
    assert.equal(c.resultsDir, join(dir, 'conf', 'out'));
  });

  test('db-safe-access.config.json in cwd is picked up by default', () => {
    put('db-safe-access.config.json', { maxRows: 7 });
    assert.equal(loadConfig(undefined, dir).maxRows, 7);
  });

  test('bad config names the file and the setting', () => {
    put('bad.json', { maxRows: 0, nope: 1, logSql: 'yes', denyKeywords: [''] });
    assert.throws(() => loadConfig('bad.json', dir), (e) => /bad\.json/.test(e.message) && /maxRows/.test(e.message) && /unknown setting nope/.test(e.message) && /logSql/.test(e.message) && /denyKeywords/.test(e.message));
    put('notjson.json', '{oops');
    assert.throws(() => loadConfig('notjson.json', dir), /notjson\.json/);
    assert.throws(() => loadConfig('missing.json', dir), /missing\.json/);
    assert.deepEqual(validateConfig([]), ['config must be an object']);
    assert.ok(validateConfig({ engineOptions: [] }).length);
    assert.ok(validateConfig({ timeoutMs: 1.5 }).length);
    assert.deepEqual(validateConfig({ blockingIntervalMs: 0 }), []);
  });

  test('killSwitchReason reads file and env', () => {
    assert.equal(killSwitchReason({ killSwitchFile: join(dir, 'none'), killSwitchEnv: 'X' }, {}), null);
    assert.match(killSwitchReason({ killSwitchEnv: 'X' }, { X: '1' }), /X=1/);
    writeFileSync(join(dir, 'STOP'), '');
    assert.match(killSwitchReason({ killSwitchFile: join(dir, 'STOP') }, {}), /STOP/);
  });
});

describe('guard command', () => {
  test('allowed SQL: exit 0 and guard.allow with a hash, not the SQL', async () => {
    assert.equal(await run('guard', ['select * from orders where note = \'marker-xyz\'']), 0);
    const l = lines.find((x) => x.event === 'guard.allow');
    assert.match(l.sqlSha256, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(l).includes('marker-xyz'));
  });

  test('denied SQL: exit 1 and guard.deny with the rule', async () => {
    assert.equal(await run('guard', ['select 1; drop table orders']), 1);
    assert.equal(lines.find((x) => x.event === 'guard.deny').rule, 'multiple-statements');
  });

  test('a SQL file works, and extra deny keywords from the config apply', async () => {
    put('q.sql', 'SELECT secret_col FROM t');
    put('c.json', { denyKeywords: ['secret_col'] });
    assert.equal(await run('guard', ['--file', 'q.sql']), 0);
    assert.equal(await run('guard', ['--file', 'q.sql', '--config', 'c.json']), 1);
  });

  test('no input is a usage error (exit 2)', async () => {
    assert.equal(await run('guard', []), 2);
  });

  test('a missing file is an error that names it', async () => {
    assert.equal(await run('guard', ['--file', 'nope.sql']), 1);
    assert.ok(lines.some((l) => l.event === 'db-safe-access.guard.fail' && /nope\.sql/.test(l.message)));
  });
});

describe('run-checks command', () => {
  test('runs a checks file by path and writes the results file in resultsDir', async () => {
    put('checks/shop.json', goodChecks);
    assert.equal(await run('run-checks', ['checks/shop.json']), 0);
    const files = readdirSync(join(dir, 'results'));
    assert.equal(files.length, 1);
    assert.match(files[0], /^shop\..+\.json$/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'results', files[0]), 'utf8')).results[0].rows, [{ count: 8 }]);
    assert.ok(events().includes('checks.done'));
  });

  test('a bare name is looked up in checksDir', async () => {
    put('checks/shop.json', goodChecks);
    assert.equal(await run('run-checks', ['shop']), 0);
  });

  test('a refused file: exit 1, problems logged by query id, nothing written', async () => {
    put('checks/shop.json', { ...goodChecks, queries: [...goodChecks.queries, { id: 'evil', sql: 'delete from orders' }] });
    assert.equal(await run('run-checks', ['checks/shop.json']), 1);
    assert.ok(lines.some((l) => l.event === 'checks.problem' && /evil/.test(l.message)));
    assert.equal(existsSync(join(dir, 'results')), false);
  });

  test('kill switch by env refuses the run (exit 1)', async () => {
    put('checks/shop.json', goodChecks);
    assert.equal(await run('run-checks', ['checks/shop.json'], { DB_SAFE_ACCESS_KILL: '1' }), 1);
    assert.equal(existsSync(join(dir, 'results')), false);
  });

  test('a failing query gives exit 1 but still writes results', async () => {
    put('checks/shop.json', { ...goodChecks, queries: [{ id: 'x', sql: 'select * from nope' }] });
    assert.equal(await run('run-checks', ['checks/shop.json']), 1);
    assert.equal(readdirSync(join(dir, 'results')).length, 1);
  });

  test('usage errors exit 2: no file, two files, unknown flag, missing checks file', async () => {
    assert.equal(await run('run-checks', []), 2);
    assert.equal(await run('run-checks', ['a.json', 'b.json']), 2);
    assert.equal(await run('run-checks', ['--nope']), 2);
    assert.equal(await run('run-checks', ['missing.json']), 1);
  });

  test('--engine-module loads createEngine(config) from a module', async () => {
    put('checks/shop.json', goodChecks);
    put('eng.mjs', "export const createEngine = (config) => ({ query: async () => ({ columns: ['seen'], rows: [{ seen: config.engineOptions.token }] }), blocking: async () => [], snapshotSchema: async () => ({}) });");
    put('c.json', { engineOptions: { token: 'visible' } });
    assert.equal(await run('run-checks', ['checks/shop.json', '--engine-module', 'eng.mjs', '--config', 'c.json']), 0);
    const f = readdirSync(join(dir, 'results'))[0];
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'results', f), 'utf8')).results[0].rows, [{ seen: 'visible' }]);
  });

  test('bad engine modules are named', async () => {
    put('checks/shop.json', goodChecks);
    put('noexport.mjs', 'export const x = 1;');
    put('badshape.mjs', 'export const createEngine = () => ({ query() {} });');
    assert.equal(await run('run-checks', ['checks/shop.json', '--engine-module', 'noexport.mjs']), 2);
    assert.equal(await run('run-checks', ['checks/shop.json', '--engine-module', 'badshape.mjs']), 2);
    assert.equal(await run('run-checks', ['checks/shop.json', '--engine-module', 'absent.mjs']), 2);
    assert.ok(lines.some((l) => /noexport\.mjs must export createEngine/.test(l.message)));
    assert.ok(lines.some((l) => /badshape\.mjs: engine lacks method blocking/.test(l.message)));
  });
});

describe('blocking command', () => {
  const blocking = [{ blockerId: '52', blockedId: '61', waitMs: 4000, resource: 'table orders' }];

  test('no blocking: exit 0, one line per poll', async () => {
    assert.equal(await run('blocking', ['--polls', '2', '--interval-ms', '1']), 0);
    assert.equal(events().filter((e) => e === 'blocking.none').length, 2);
  });

  test('blocking found: chains printed each poll, exit 1', async () => {
    put('c.json', { engineOptions: { blocking } });
    assert.equal(await run('blocking', ['--polls', '3', '--interval-ms', '1', '--config', 'c.json']), 1);
    const chains = lines.filter((l) => l.event === 'blocking.chain');
    assert.equal(chains.length, 3);
    assert.deepEqual(chains[0].path, ['52', '61']);
    assert.match(chains[0].message, /52 -> 61/);
  });

  test('polls and interval default from the config; bad flags exit 2', async () => {
    put('c.json', { blockingPolls: 2, blockingIntervalMs: 1 });
    assert.equal(await run('blocking', ['--config', 'c.json']), 0);
    assert.equal(events().filter((e) => e === 'blocking.none').length, 2);
    assert.equal(await run('blocking', ['--polls', 'many']), 2);
  });

  test('the kill switch stops it', async () => {
    assert.equal(await run('blocking', ['--polls', '1'], { DB_SAFE_ACCESS_KILL: '1' }), 1);
    assert.ok(!events().includes('blocking.none'));
  });
});

describe('snapshot-schema and diff-schema commands', () => {
  test('writes a sorted snapshot, and a second run says unchanged and writes nothing', async () => {
    assert.equal(await run('snapshot-schema', ['--out', 'snaps/a.json']), 0);
    const first = readFileSync(join(dir, 'snaps', 'a.json'), 'utf8');
    assert.deepEqual(JSON.parse(first).tables.map((t) => t.name), ['customers', 'orders', 'products']);
    assert.ok(events().includes('snapshot.written'));
    lines.length = 0;
    assert.equal(await run('snapshot-schema', ['--out', 'snaps/a.json']), 0);
    assert.ok(events().includes('snapshot.unchanged'));
    assert.ok(!events().includes('snapshot.written'));
    assert.equal(readFileSync(join(dir, 'snaps', 'a.json'), 'utf8'), first);
  });

  test('the default location is the results folder', async () => {
    assert.equal(await run('snapshot-schema', []), 0);
    assert.ok(existsSync(join(dir, 'results', 'schema-snapshot.json')));
  });

  test('diff of the same snapshot: exit 0, says so', async () => {
    await run('snapshot-schema', ['--out', 'a.json']);
    lines.length = 0;
    assert.equal(await run('diff-schema', ['a.json', 'a.json']), 0);
    assert.ok(events().includes('diff.same'));
  });

  test('diff of different snapshots: exit 1, human lines and a machine-readable --out report', async () => {
    await run('snapshot-schema', ['--out', 'a.json']);
    const b = JSON.parse(readFileSync(join(dir, 'a.json'), 'utf8'));
    b.tables.find((t) => t.name === 'orders').columns.push({ name: 'note', type: 'text', nullable: true });
    b.tables = b.tables.filter((t) => t.name !== 'products');
    put('b.json', b);
    lines.length = 0;
    assert.equal(await run('diff-schema', ['a.json', 'b.json', '--out', 'report.json']), 1);
    const msgs = lines.filter((l) => l.event === 'diff.change').map((l) => l.message);
    assert.ok(msgs.includes('+ column orders.note'));
    assert.ok(msgs.includes('- table products'));
    const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
    assert.equal(report.equal, false);
    assert.ok(report.added.includes('column orders.note'));
    assert.ok(lines.some((l) => l.event === 'diff.summary' && l.added === 1));
  });

  test('diff errors name the file; wrong argument count is a usage error', async () => {
    put('bad.json', '{oops');
    await run('snapshot-schema', ['--out', 'a.json']);
    assert.equal(await run('diff-schema', ['a.json', 'bad.json']), 2);
    assert.ok(lines.some((l) => /bad\.json/.test(l.message) && l.level === 'error'));
    assert.equal(await run('diff-schema', ['a.json']), 2);
    put('wrong.json', { version: 1, tables: 'x' });
    assert.equal(await run('diff-schema', ['a.json', 'wrong.json']), 1);
  });

  test('the kill switch stops snapshots', async () => {
    assert.equal(await run('snapshot-schema', ['--out', 'a.json'], { DB_SAFE_ACCESS_KILL: '1' }), 1);
    assert.equal(existsSync(join(dir, 'a.json')), false);
  });
});

test('unknown command is a usage error', async () => {
  assert.equal(await run('frobnicate', []), 2);
  assert.ok(events().includes('cli.usage'));
});
