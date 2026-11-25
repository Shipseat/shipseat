// Conformance suite for DbEngine implementations. Run it from your own test file:
//   import { defineEngineConformance } from '@shipseat/db-deploy/conformance';
//   defineEngineConformance('my-engine', () => createEngine(testConfig));
import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

/**
 * @typedef {object} DbEngine
 * @property {(catalog: string) => Promise<void>} ensureLedger  Create the ledger if missing; never changes existing rows.
 * @property {(catalog: string) => Promise<{key: string, fingerprint: string, appliedAt: string}[]>} listApplied  Oldest first; [] when the ledger does not exist yet (read-only, never creates it).
 * @property {(catalog: string, file: {key: string, sql: string, fingerprint: string, durationMs?: number, toolVersion?: string}) => Promise<void>} applyFile
 *   Run the sql and insert the ledger row in ONE transaction. On failure roll back both and throw.
 * @property {() => Promise<void>} close
 */

/**
 * Define the node:test suite every engine must pass.
 * @param {string} name label for the suite
 * @param {() => DbEngine | Promise<DbEngine>} makeEngine returns a fresh engine with an empty ledger each call
 * @param {{okSql?: string, failingSql?: string}} [opts] okSql must succeed. failingSql must fail AFTER its
 *   first statement has run, so a missing rollback is visible. Defaults suit the memory engine.
 */
export function defineEngineConformance(name, makeEngine, { okSql = 'SELECT 1;', failingSql = 'SELECT 1;\nSELECT __fail__;' } = {}) {
  const open = [];
  const fresh = async () => { const e = await makeEngine(); open.push(e); return e; };
  const file = (key, sql = okSql) => ({ key, sql, fingerprint: `fp-${key}` });

  describe(`DbEngine conformance: ${name}`, () => {
    afterEach(async () => { while (open.length) await open.pop().close(); });

    test('a new ledger is empty', async () => {
      const e = await fresh();
      await e.ensureLedger('shop');
      assert.deepEqual(await e.listApplied('shop'), []);
    });

    test('listApplied before ensureLedger returns an empty list', async () => {
      const e = await fresh();
      assert.deepEqual(await e.listApplied('shop'), []);
    });

    test('ensureLedger twice keeps the rows', async () => {
      const e = await fresh();
      await e.ensureLedger('shop');
      await e.applyFile('shop', file('schema/001_a.sql'));
      await e.ensureLedger('shop');
      assert.equal((await e.listApplied('shop')).length, 1);
    });

    test('listApplied returns key, fingerprint and a UTC appliedAt, oldest first', async () => {
      const e = await fresh();
      await e.ensureLedger('shop');
      await e.applyFile('shop', file('schema/001_a.sql'));
      await e.applyFile('shop', file('schema/002_b.sql'));
      const rows = await e.listApplied('shop');
      assert.deepEqual(rows.map((r) => r.key), ['schema/001_a.sql', 'schema/002_b.sql']);
      assert.equal(rows[0].fingerprint, 'fp-schema/001_a.sql');
      for (const r of rows) {
        assert.equal(typeof r.appliedAt, 'string');
        assert.equal(new Date(r.appliedAt).toISOString(), r.appliedAt);
      }
    });

    test('a failing file throws, rolls back, and writes no ledger row', async () => {
      const e = await fresh();
      await e.ensureLedger('shop');
      await e.applyFile('shop', file('schema/001_a.sql'));
      await assert.rejects(() => e.applyFile('shop', file('schema/002_bad.sql', failingSql)));
      assert.deepEqual((await e.listApplied('shop')).map((r) => r.key), ['schema/001_a.sql']);
    });

    test('after a failure the same key can be applied once fixed', async () => {
      const e = await fresh();
      await e.ensureLedger('shop');
      await assert.rejects(() => e.applyFile('shop', file('schema/001_a.sql', failingSql)));
      await e.applyFile('shop', file('schema/001_a.sql'));
      assert.equal((await e.listApplied('shop')).length, 1);
    });

    test('applying a key twice is refused and leaves one row', async () => {
      const e = await fresh();
      await e.ensureLedger('shop');
      await e.applyFile('shop', file('schema/001_a.sql'));
      await assert.rejects(() => e.applyFile('shop', file('schema/001_a.sql')));
      assert.equal((await e.listApplied('shop')).length, 1);
    });

    test('ledgers of different catalogs are independent', async () => {
      const e = await fresh();
      await e.ensureLedger('shop');
      await e.ensureLedger('audit');
      await e.applyFile('shop', file('schema/001_a.sql'));
      assert.deepEqual(await e.listApplied('audit'), []);
    });
  });
}
