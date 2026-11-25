import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineEngineConformance } from '../src/engine-conformance.mjs';
import { createEngine, splitStatements } from '../src/engines/memory.mjs';

defineEngineConformance('memory', () => createEngine());

test('splitStatements splits on semicolons at line end and drops blanks', () => {
  assert.deepEqual(splitStatements('SELECT 1;\n\nSELECT 2;'), ['SELECT 1', 'SELECT 2']);
  assert.deepEqual(splitStatements("SELECT ';' AS x;"), ["SELECT ';' AS x"]);
  assert.deepEqual(splitStatements('   \n'), []);
});

test('memory engine records statements and the ledger row with duration and tool version', async () => {
  const e = createEngine();
  await e.ensureLedger('shop');
  await e.applyFile('shop', { key: 'schema/001_a.sql', sql: 'SELECT 1;\nSELECT 2;', fingerprint: 'f', toolVersion: '9.9.9' });
  assert.deepEqual(e.statements('shop'), ['SELECT 1', 'SELECT 2']);
  const [row] = e.ledgerRows('shop');
  assert.equal(row.toolVersion, '9.9.9');
  assert.equal(typeof row.durationMs, 'number');
});

test('a failing statement leaves no statements and no ledger row', async () => {
  const e = createEngine();
  await e.ensureLedger('shop');
  await assert.rejects(() => e.applyFile('shop', { key: 'schema/001_a.sql', sql: 'SELECT 1;\nSELECT __fail__;', fingerprint: 'f' }), /schema\/001_a\.sql.*__fail__/);
  assert.deepEqual(e.statements('shop'), []);
  assert.deepEqual(e.ledgerRows('shop'), []);
});

test('the failure token is configurable', async () => {
  const e = createEngine({ engineOptions: { failToken: 'BOOM' } });
  await e.ensureLedger('shop');
  await e.applyFile('shop', { key: 'schema/001_a.sql', sql: 'SELECT __fail__;', fingerprint: 'f' });
  await assert.rejects(() => e.applyFile('shop', { key: 'schema/002_b.sql', sql: 'SELECT BOOM;', fingerprint: 'f' }));
});

test('applyFile before ensureLedger names the catalog', async () => {
  await assert.rejects(() => createEngine().applyFile('shop', { key: 'k', sql: 'SELECT 1;', fingerprint: 'f' }), /catalog shop/);
});

test('stateFile keeps the ledger between engine instances', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'db-deploy-state-'));
  try {
    const cfg = { engineOptions: { stateFile: join(dir, 'state.json') } };
    const a = createEngine(cfg);
    await a.ensureLedger('shop');
    await a.applyFile('shop', { key: 'schema/001_a.sql', sql: 'SELECT 1;', fingerprint: 'f' });
    assert.deepEqual((await createEngine(cfg).listApplied('shop')).map((r) => r.key), ['schema/001_a.sql']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
