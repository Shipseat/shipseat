import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSnapshot, normalizeSnapshot, diffSchema, formatDiff } from '../src/schema.mjs';
import { buildChains } from '../src/blocking.mjs';
import { createEngine } from '../src/engines/memory.mjs';

const minimal = { version: 1, tables: [{ name: 't', columns: [{ name: 'a', type: 'x', nullable: true }] }] };
const snap = async () => createEngine().snapshotSchema();

test('snapshot is deterministic: unsorted input, same bytes out', async () => {
  const a = await snap();
  const b = structuredClone(a);
  b.tables.reverse();
  for (const t of b.tables) { t.columns.reverse(); t.indexes.reverse(); t.foreignKeys.reverse(); }
  assert.equal(JSON.stringify(normalizeSnapshot(a)), JSON.stringify(normalizeSnapshot(b)));
  assert.deepEqual(normalizeSnapshot(a).tables.map((t) => t.name), ['customers', 'orders', 'products']);
  assert.deepEqual(normalizeSnapshot(a).tables[1].columns.map((c) => c.name), ['customer_id', 'id', 'product_id', 'qty', 'status']);
});

test('normalize does not mutate its input and fills optional lists', () => {
  const input = { version: 1, tables: [{ name: 't', columns: [{ name: 'b', type: 'text', nullable: true }, { name: 'a', type: 'text', nullable: true }] }] };
  const before = JSON.stringify(input);
  const out = normalizeSnapshot(input);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(out.tables[0].primaryKey, []);
  assert.deepEqual(out.tables[0].indexes, []);
});

test('invalid snapshots are named', () => {
  assert.deepEqual(validateSnapshot(minimal), []);
  assert.ok(validateSnapshot(null).length);
  assert.ok(validateSnapshot({ version: 2, tables: [] }).some((e) => /version/.test(e)));
  assert.ok(validateSnapshot({ version: 1 }).some((e) => /tables/.test(e)));
  assert.ok(validateSnapshot({ version: 1, tables: [{ columns: [] }] }).some((e) => /name required/.test(e)));
  assert.ok(validateSnapshot({ version: 1, tables: [{ name: 't', columns: [{ name: 'a' }] }] }).some((e) => /t\)\.columns\[0\]/.test(e)));
  assert.ok(validateSnapshot({ version: 1, tables: [{ name: 't', columns: [{ name: 'a', type: 'x', nullable: true }] }, { name: 't', columns: [{ name: 'a', type: 'x', nullable: true }] }] }).some((e) => /duplicate table/.test(e)));
  assert.throws(() => normalizeSnapshot({ version: 1, tables: 'x' }), /invalid schema snapshot/);
});


test('diff of identical schemas is equal and empty', async () => {
  const a = await snap();
  const d = diffSchema(a, structuredClone(a));
  assert.deepEqual(d, { equal: true, added: [], removed: [], changed: [] });
  assert.deepEqual(formatDiff(d), []);
});

test('diff reports added, removed and changed objects', async () => {
  const a = await snap();
  const b = structuredClone(a);
  const orders = b.tables.find((t) => t.name === 'orders');
  orders.columns.push({ name: 'note', type: 'text', nullable: true });          // added column
  orders.columns = orders.columns.filter((c) => c.name !== 'qty');                // removed column
  orders.columns.find((c) => c.name === 'status').type = 'varchar';               // changed type
  orders.columns.find((c) => c.name === 'status').nullable = true;                // changed nullability
  orders.indexes = orders.indexes.filter((i) => i.name !== 'orders_status');      // removed index
  orders.indexes.push({ name: 'orders_customer', columns: ['customer_id'], unique: false }); // added index
  b.tables = b.tables.filter((t) => t.name !== 'products');                       // removed table
  b.tables.push({ name: 'shipments', columns: [{ name: 'id', type: 'integer', nullable: false }], primaryKey: ['id'], foreignKeys: [], indexes: [] }); // added table
  b.tables.find((t) => t.name === 'customers').primaryKey = ['id', 'name'];       // changed key

  const d = diffSchema(a, b);
  assert.equal(d.equal, false);
  assert.ok(d.added.includes('table shipments'));
  assert.ok(d.added.includes('column orders.note'));
  assert.ok(d.added.includes('index orders.orders_customer'));
  assert.ok(d.removed.includes('table products'));
  assert.ok(d.removed.includes('column orders.qty'));
  assert.ok(d.removed.includes('index orders.orders_status'));
  const status = d.changed.find((c) => c.path === 'column orders.status');
  assert.deepEqual(status.from, { type: 'text', nullable: false });
  assert.deepEqual(status.to, { type: 'varchar', nullable: true });
  assert.deepEqual(d.changed.find((c) => c.path === 'primaryKey customers').to, ['id', 'name']);
  assert.deepEqual([...d.added], [...d.added].sort());
  const lines = formatDiff(d);
  assert.ok(lines.includes('+ table shipments'));
  assert.ok(lines.includes('- column orders.qty'));
  assert.ok(lines.some((l) => l.startsWith('~ column orders.status: ')));
});

test('diff sees a changed foreign key and column order does not matter', async () => {
  const a = await snap();
  const b = structuredClone(a);
  const orders = b.tables.find((t) => t.name === 'orders');
  orders.columns.reverse();
  assert.equal(diffSchema(a, b).equal, true);
  orders.foreignKeys[0].references.table = 'other';
  const d = diffSchema(a, b);
  assert.equal(d.equal, false);
  assert.ok(d.added.length + d.removed.length + d.changed.length >= 1);
});

test('buildChains: a chain, a fan-out and a cycle', () => {
  assert.deepEqual(buildChains([]), []);
  const chain = buildChains([
    { blockerId: 52, blockedId: 61, waitMs: 4000, resource: 'table orders' },
    { blockerId: 61, blockedId: 70, waitMs: 900, resource: 'row orders:7' },
  ]);
  assert.deepEqual(chain, [{ path: ['52', '61', '70'], waitMs: 4000, resource: 'row orders:7', cycle: false }]);
  const fan = buildChains([
    { blockerId: 'a', blockedId: 'b', waitMs: 1, resource: 'r' },
    { blockerId: 'a', blockedId: 'c', waitMs: 2, resource: 'r' },
  ]);
  assert.deepEqual(fan.map((c) => c.path), [['a', 'b'], ['a', 'c']]);
  const cyc = buildChains([
    { blockerId: 'x', blockedId: 'y', waitMs: 5, resource: 'r' },
    { blockerId: 'y', blockedId: 'x', waitMs: 6, resource: 'r' },
  ]);
  assert.equal(cyc.length, 1);
  assert.equal(cyc[0].cycle, true);
  assert.deepEqual(cyc[0].path, ['x', 'y', 'x']);
});
