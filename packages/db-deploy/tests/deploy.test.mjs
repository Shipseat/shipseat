import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply, plan, verify, DeployError, VERSION } from '../src/deploy.mjs';
import { createEngine } from '../src/engines/memory.mjs';
import { capture, makeTree } from './helpers.mjs';

const keys = (engine, catalog = 'shop') => engine.ledgerRows(catalog).map((r) => r.key);
const base = {
  'shop/schema/001_a.sql': 'SELECT a;',
  'shop/schema/002_b.sql': 'SELECT b;',
  'shop/static-data/001_s.sql': 'SELECT s;',
};

async function withTree(files, overrides, fn) {
  const t = makeTree(files, overrides);
  const engine = createEngine();
  const c = capture();
  try { await fn({ ...t, engine, ...c }); } finally { t.cleanup(); }
}

test('apply runs kinds in kindOrder, then by number, and ledgers every file', () => withTree({ ...base, 'shop/non-prod/001_n.sql': 'SELECT n;' }, {}, async ({ config, engine, log }) => {
  const r = await apply(config, engine, log, { env: 'dev' });
  assert.equal(r.applied, 4);
  assert.deepEqual(keys(engine), ['schema/001_a.sql', 'schema/002_b.sql', 'static-data/001_s.sql', 'non-prod/001_n.sql']);
  assert.deepEqual(engine.statements('shop'), ['SELECT a', 'SELECT b', 'SELECT s', 'SELECT n']);
  assert.equal(engine.ledgerRows('shop')[0].toolVersion, VERSION);
}));

test('a custom kindOrder changes the order', () => withTree(base, { kindOrder: ['static-data', 'schema', 'non-prod', 'maintenance'] }, async ({ config, engine, log }) => {
  await apply(config, engine, log, { env: 'dev' });
  assert.equal(keys(engine)[0], 'static-data/001_s.sql');
}));

test('catalogs apply in configured order with separate ledgers', () => withTree({ ...base, 'audit/schema/001_e.sql': 'SELECT e;' }, { catalogs: ['audit', 'shop'] }, async ({ config, engine, log }) => {
  await apply(config, engine, log, { env: 'dev' });
  assert.deepEqual(keys(engine, 'audit'), ['schema/001_e.sql']);
  assert.equal(keys(engine).length, 3);
}));

test('--catalog limits the run to one catalog and rejects unknown ones', () => withTree({ ...base, 'audit/schema/001_e.sql': 'SELECT e;' }, { catalogs: ['shop', 'audit'] }, async ({ config, engine, log }) => {
  await apply(config, engine, log, { env: 'dev', catalog: 'audit' });
  assert.deepEqual(await engine.listApplied('shop'), []);
  assert.equal(keys(engine, 'audit').length, 1);
  await assert.rejects(() => apply(config, engine, log, { env: 'dev', catalog: 'nope' }), /catalog nope is not in the config/);
}));

test('second apply applies nothing and says so', () => withTree(base, {}, async ({ config, engine, log, lines }) => {
  await apply(config, engine, log, { env: 'dev' });
  const before = JSON.stringify(engine.ledgerRows('shop'));
  lines.length = 0;
  const r = await apply(config, engine, log, { env: 'dev' });
  assert.equal(r.applied, 0);
  assert.equal(r.upToDate, 3);
  assert.equal(JSON.stringify(engine.ledgerRows('shop')), before);
  assert.match(lines.find((l) => l.event === 'db-deploy.summary').message, /nothing to apply: 0 files applied/);
}));

test('a new file after a run is the only one applied', () => withTree(base, {}, async ({ config, engine, log, write }) => {
  await apply(config, engine, log, { env: 'dev' });
  write('shop/schema/003_c.sql', 'SELECT c;');
  const r = await apply(config, engine, log, { env: 'dev' });
  assert.equal(r.applied, 1);
  assert.equal(keys(engine).at(-1), 'schema/003_c.sql');
}));

test('plan lists what apply would do and changes nothing, not even the ledger', () => withTree(base, {}, async ({ config, engine, log, lines }) => {
  const r = await plan(config, engine, log, { env: 'dev' });
  assert.equal(r.pending, 3);
  assert.deepEqual(lines.filter((l) => l.event === 'db-deploy.would-apply').map((l) => l.key), ['schema/001_a.sql', 'schema/002_b.sql', 'static-data/001_s.sql']);
  assert.deepEqual(await engine.listApplied('shop'), []);
  assert.throws(() => engine.statements('shop'), /not created/);
}));

test('plan after apply reports nothing to apply', () => withTree(base, {}, async ({ config, engine, log, lines }) => {
  await apply(config, engine, log, { env: 'dev' });
  lines.length = 0;
  assert.equal((await plan(config, engine, log, { env: 'dev' })).pending, 0);
  assert.match(lines.find((l) => l.event === 'db-deploy.summary').message, /nothing to apply/);
}));

test('an edited file is rejected, naming the file and both fingerprints, and nothing else runs', () => withTree(base, {}, async ({ config, engine, log, write }) => {
  await apply(config, engine, log, { env: 'dev' });
  write('shop/schema/001_a.sql', 'SELECT edited;');
  write('shop/schema/003_new.sql', 'SELECT new;');
  await assert.rejects(() => apply(config, engine, log, { env: 'dev' }), (err) => {
    assert.ok(err instanceof DeployError);
    assert.match(err.problems[0], /shop schema\/001_a\.sql: file changed .*ledger fingerprint [0-9a-f]{64}, file fingerprint [0-9a-f]{64}/);
    return true;
  });
  assert.equal(keys(engine).length, 3);
  await assert.rejects(() => plan(config, engine, log, { env: 'dev' }), /001_a\.sql/);
}));

test('CRLF and trailing-space changes to an applied file are not edits', () => withTree(base, {}, async ({ config, engine, log, write }) => {
  await apply(config, engine, log, { env: 'dev' });
  write('shop/schema/001_a.sql', 'SELECT a;  \r\n');
  assert.equal((await apply(config, engine, log, { env: 'dev' })).applied, 0);
}));

test('a ledgered file missing on disk is rejected unless --allow-missing', () => withTree(base, {}, async ({ config, engine, log, dir }) => {
  await apply(config, engine, log, { env: 'dev' });
  (await import('node:fs')).rmSync(`${dir}/db/pg/shop/schema/002_b.sql`);
  await assert.rejects(() => apply(config, engine, log, { env: 'dev' }), /shop schema\/002_b\.sql: recorded in the ledger but missing on disk/);
  const r = await apply(config, engine, log, { env: 'dev', allowMissing: true });
  assert.deepEqual(r.catalogs[0].missing, ['schema/002_b.sql']);
}));

test('a failing file rolls back, leaves the ledger unchanged, stops the run and names file and message', () => withTree({
  'shop/schema/001_a.sql': 'SELECT a;',
  'shop/schema/002_bad.sql': 'SELECT one;\nSELECT __fail__;',
  'shop/schema/003_c.sql': 'SELECT c;',
  'shop/static-data/001_s.sql': 'SELECT s;',
}, {}, async ({ config, engine, log, events }) => {
  await assert.rejects(() => apply(config, engine, log, { env: 'dev' }), (err) => {
    assert.match(err.message, /shop schema\/002_bad\.sql failed and was rolled back; run stopped after 1 applied file/);
    assert.match(err.message, /__fail__/);
    return true;
  });
  assert.deepEqual(keys(engine), ['schema/001_a.sql']);
  assert.deepEqual(engine.statements('shop'), ['SELECT a']);
  assert.ok(events().includes('db-deploy.file.fail'));
  assert.ok(events().includes('db-deploy.apply.fail'));
}));

test('a failure in the first catalog stops later catalogs', () => withTree({
  'audit/schema/001_bad.sql': 'SELECT __fail__;',
  'shop/schema/001_a.sql': 'SELECT a;',
}, { catalogs: ['audit', 'shop'] }, async ({ config, engine, log }) => {
  await assert.rejects(() => apply(config, engine, log, { env: 'dev' }), /audit schema\/001_bad\.sql/);
  assert.deepEqual(await engine.listApplied('shop'), []);
}));

test('after the failing file is fixed (it was never ledgered) a rerun applies it', () => withTree({ 'shop/schema/001_bad.sql': 'SELECT __fail__;' }, {}, async ({ config, engine, log, write }) => {
  await assert.rejects(() => apply(config, engine, log, { env: 'dev' }));
  write('shop/schema/001_bad.sql', 'SELECT fixed;');
  assert.equal((await apply(config, engine, log, { env: 'dev' })).applied, 1);
}));

test('--env is required', () => withTree(base, {}, async ({ config, engine, log }) => {
  await assert.rejects(() => apply(config, engine, log, {}), /--env is required/);
}));

test('env headers filter files; skipped files are logged with the reason and not ledgered', () => withTree({
  'shop/schema/001_a.sql': 'SELECT a;',
  'shop/schema/002_dev_only.sql': '-- env: dev,test\nSELECT d;',
  'shop/schema/003_not_prod.sql': '-- env: !prod\nSELECT np;',
}, {}, async ({ config, engine, log, lines }) => {
  await apply(config, engine, log, { env: 'stage' });
  assert.deepEqual(keys(engine), ['schema/001_a.sql', 'schema/003_not_prod.sql']);
  const skip = lines.find((l) => l.event === 'db-deploy.skip');
  assert.equal(skip.key, 'schema/002_dev_only.sql');
  assert.match(skip.reason, /env header excludes environment stage/);
  await apply(config, engine, log, { env: 'dev' });
  assert.deepEqual(keys(engine).slice(2), ['schema/002_dev_only.sql']);
}));

test('an env-skipped file is not reported by verify, a pending one is', () => withTree({
  'shop/schema/001_a.sql': 'SELECT a;',
  'shop/schema/002_dev_only.sql': '-- env: dev\nSELECT d;',
}, {}, async ({ config, engine, log }) => {
  await apply(config, engine, log, { env: 'prod' });
  await verify(config, engine, log, { env: 'prod' });
  await assert.rejects(() => verify(config, engine, log, { env: 'dev' }), /002_dev_only\.sql: on disk, not applied yet/);
}));

test('non-prod files are skipped in production environments only', () => withTree({ ...base, 'shop/non-prod/001_n.sql': 'SELECT n;' }, { productionEnvironments: ['prod', 'live'] }, async ({ config, engine, log, lines }) => {
  await apply(config, engine, log, { env: 'live' });
  assert.equal(keys(engine).includes('non-prod/001_n.sql'), false);
  assert.match(lines.find((l) => l.key === 'non-prod/001_n.sql').reason, /does not run in production environment live/);
  await apply(config, engine, log, { env: 'dev' });
  assert.equal(keys(engine).at(-1), 'non-prod/001_n.sql');
}));

test('maintenance runs only with --include maintenance', () => withTree({ ...base, 'shop/maintenance/001_m.sql': 'SELECT m;' }, {}, async ({ config, engine, log, lines }) => {
  await apply(config, engine, log, { env: 'dev' });
  assert.equal(keys(engine).includes('maintenance/001_m.sql'), false);
  assert.match(lines.find((l) => l.key === 'maintenance/001_m.sql').reason, /--include maintenance/);
  await apply(config, engine, log, { env: 'dev', include: ['maintenance'] });
  assert.equal(keys(engine).at(-1), 'maintenance/001_m.sql');
}));

test('--include with a kind that does not exist is an error', () => withTree(base, {}, async ({ config, engine, log }) => {
  await assert.rejects(() => apply(config, engine, log, { env: 'dev', include: ['nope'] }), /--include nope/);
}));

test('bad file names, empty files and bad headers refuse the run before anything is applied', () => withTree({
  'shop/schema/001_a.sql': 'SELECT a;',
  'shop/schema/002_empty.sql': '  ',
  'shop/schema/003_hdr.sql': '-- env: dev,\nSELECT 1;',
  'shop/schema/oops.sql': 'SELECT 1;',
}, {}, async ({ config, engine, log }) => {
  await assert.rejects(() => apply(config, engine, log, { env: 'dev' }), (err) => {
    assert.equal(err.problems.length, 3);
    assert.ok(err.problems.some((p) => /oops\.sql/.test(p)));
    assert.ok(err.problems.some((p) => /002_empty\.sql: file is empty/.test(p)));
    assert.ok(err.problems.some((p) => /003_hdr\.sql:1: env header has an empty name/.test(p)));
    return true;
  });
  assert.deepEqual(await engine.listApplied('shop'), []);
}));

test('a configured catalog with no directory refuses the run', () => withTree(base, { catalogs: ['shop', 'ghost'] }, async ({ config, engine, log }) => {
  await assert.rejects(() => apply(config, engine, log, { env: 'dev' }), /catalog directory not found for catalog ghost/);
  assert.deepEqual(await engine.listApplied('shop'), []);
}));

test('verify passes when ledger and disk match and fails on edits, missing and pending files', () => withTree(base, {}, async ({ config, engine, log, write, dir }) => {
  await apply(config, engine, log, { env: 'dev' });
  assert.equal((await verify(config, engine, log, { env: 'dev' })).upToDate, 3);
  write('shop/schema/003_new.sql', 'SELECT new;');
  await assert.rejects(() => verify(config, engine, log, { env: 'dev' }), /003_new\.sql: on disk, not applied yet/);
  write('shop/schema/003_new.sql', 'SELECT new;');
  (await import('node:fs')).rmSync(`${dir}/db/pg/shop/schema/003_new.sql`);
  write('shop/schema/001_a.sql', 'SELECT edited;');
  (await import('node:fs')).rmSync(`${dir}/db/pg/shop/schema/002_b.sql`);
  await assert.rejects(() => verify(config, engine, log, { env: 'dev', allowMissing: true }), (err) => {
    assert.equal(err.problems.length, 2);
    assert.ok(err.problems.some((p) => /001_a\.sql: file changed/.test(p)));
    assert.ok(err.problems.some((p) => /002_b\.sql: recorded in the ledger but missing/.test(p)));
    return true;
  });
}));
