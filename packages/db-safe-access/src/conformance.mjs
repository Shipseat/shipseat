// Conformance suite for ReadEngine implementations. Call inside a node:test file:
//   defineReadEngineConformance('my-engine', () => createEngine(config), { rowsSql: 'SELECT ...' })
// The factory must return a fresh engine on each call.
//   rowsSql: a SELECT that returns at least 3 rows (default suits the in-memory shop dataset).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSnapshot, validateSnapshot } from './schema.mjs';

/** @param {string} name @param {() => object} make @param {{rowsSql?: string}} [opts] */
export function defineReadEngineConformance(name, make, { rowsSql = 'select * from orders' } = {}) {
  describe(`ReadEngine conformance: ${name}`, () => {
    test('has query, blocking and snapshotSchema', () => {
      const e = make();
      for (const m of ['query', 'blocking', 'snapshotSchema']) assert.equal(typeof e[m], 'function', `missing method ${m}`);
    });

    test('query returns columns and rows (objects keyed by column)', async () => {
      const r = await make().query(rowsSql, { maxRows: 100, timeoutMs: 5000 });
      assert.ok(Array.isArray(r.columns) && r.columns.every((c) => typeof c === 'string'));
      assert.ok(Array.isArray(r.rows) && r.rows.length >= 3);
      for (const row of r.rows) assert.deepEqual(Object.keys(row).sort(), [...r.columns].sort());
    });

    test('query never returns more than maxRows', async () => {
      const r = await make().query(rowsSql, { maxRows: 2, timeoutMs: 5000 });
      assert.equal(r.rows.length, 2);
    });

    test('query rejects on SQL it cannot run', async () => {
      await assert.rejects(make().query('select * from no_such_table_xyz', { maxRows: 10, timeoutMs: 1000 }));
    });

    test('blocking returns a list of { blockerId, blockedId, waitMs, resource }', async () => {
      const list = await make().blocking();
      assert.ok(Array.isArray(list));
      for (const b of list) {
        assert.deepEqual(Object.keys(b).sort(), ['blockedId', 'blockerId', 'resource', 'waitMs']);
        assert.equal(typeof b.waitMs, 'number');
      }
    });

    test('snapshotSchema is valid and normalises to the same bytes every time', async () => {
      const a = await make().snapshotSchema();
      assert.deepEqual(validateSnapshot(a), []);
      assert.ok(a.tables.length >= 1);
      const e = make();
      assert.equal(JSON.stringify(normalizeSnapshot(await e.snapshotSchema())), JSON.stringify(normalizeSnapshot(await e.snapshotSchema())));
    });
  });
}
