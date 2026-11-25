// In-memory ReadEngine over a tiny fixed shop dataset. For tests and the example only.
// It understands one query shape:
//   SELECT <*|count(*)|col, col> FROM <table> [WHERE <col> = '<text>'] [LIMIT <n>]
// Anything else throws, so a test can never pass by accident on an unsupported query.

const DATA = {
  customers: [
    { id: 1, name: 'Customer A', city: 'Springfield' },
    { id: 2, name: 'Customer B', city: 'Shelbyville' },
    { id: 3, name: 'Customer C', city: 'Springfield' },
    { id: 4, name: 'Customer D', city: 'Capital City' },
    { id: 5, name: 'Customer E', city: 'Shelbyville' },
  ],
  products: [
    { id: 1, name: 'Widget', price: 9.5 },
    { id: 2, name: 'Gadget', price: 24 },
    { id: 3, name: 'Gizmo', price: 120 },
    { id: 4, name: 'Doohickey', price: 3.25 },
  ],
  orders: [
    { id: 1, customer_id: 1, product_id: 1, qty: 2, status: 'open' },
    { id: 2, customer_id: 1, product_id: 3, qty: 1, status: 'shipped' },
    { id: 3, customer_id: 2, product_id: 2, qty: 4, status: 'open' },
    { id: 4, customer_id: 3, product_id: 4, qty: 10, status: 'cancelled' },
    { id: 5, customer_id: 4, product_id: 1, qty: 1, status: 'shipped' },
    { id: 6, customer_id: 5, product_id: 2, qty: 3, status: 'open' },
    { id: 7, customer_id: 2, product_id: 4, qty: 6, status: 'shipped' },
    { id: 8, customer_id: 3, product_id: 3, qty: 2, status: 'open' },
  ],
};

// Deliberately not in sorted order, so snapshot normalisation has work to do.
const SCHEMA = {
  version: 1,
  tables: [
    {
      name: 'orders',
      columns: [
        { name: 'status', type: 'text', nullable: false }, { name: 'qty', type: 'integer', nullable: false },
        { name: 'product_id', type: 'integer', nullable: false }, { name: 'customer_id', type: 'integer', nullable: false },
        { name: 'id', type: 'integer', nullable: false },
      ],
      primaryKey: ['id'],
      foreignKeys: [
        { columns: ['product_id'], references: { table: 'products', columns: ['id'] } },
        { columns: ['customer_id'], references: { table: 'customers', columns: ['id'] } },
      ],
      indexes: [{ name: 'orders_status', columns: ['status'], unique: false }, { name: 'orders_pkey', columns: ['id'], unique: true }],
    },
    {
      name: 'customers',
      columns: [{ name: 'city', type: 'text', nullable: true }, { name: 'name', type: 'text', nullable: false }, { name: 'id', type: 'integer', nullable: false }],
      primaryKey: ['id'], foreignKeys: [], indexes: [{ name: 'customers_pkey', columns: ['id'], unique: true }],
    },
    {
      name: 'products',
      columns: [{ name: 'price', type: 'numeric', nullable: false }, { name: 'name', type: 'text', nullable: false }, { name: 'id', type: 'integer', nullable: false }],
      primaryKey: ['id'], foreignKeys: [], indexes: [{ name: 'products_pkey', columns: ['id'], unique: true }],
    },
  ],
};

const SHAPE = /^select\s+(.+?)\s+from\s+(\w+)(?:\s+where\s+(\w+)\s*=\s*'([^']*)')?(?:\s+limit\s+(\d+))?\s*;?\s*$/is;

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(new Error('aborted')); return; }
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, { once: true });
});

/**
 * createEngine({ engineOptions: { delayMs?, blocking? } }).
 * delayMs: artificial latency per query (honours the abort signal). blocking: list returned by blocking().
 * @param {{engineOptions?: {delayMs?: number, blocking?: object[]}}} [config]
 */
export function createEngine(config = {}) {
  const { delayMs = 0, blocking = [] } = config.engineOptions ?? {};
  const stats = { calls: 0, active: 0, peak: 0 };
  return {
    stats,
    async query(sql, { maxRows = Infinity, signal } = {}) {
      stats.calls += 1;
      stats.active += 1;
      stats.peak = Math.max(stats.peak, stats.active);
      try {
        if (delayMs) await wait(delayMs, signal);
        const m = SHAPE.exec(sql.replace(/\/\*.*?\*\//gs, ' ').replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim());
        if (!m) throw new Error(`memory engine does not understand: ${sql}`);
        const [, what, table, whereCol, whereVal, limit] = m;
        if (!DATA[table]) throw new Error(`memory engine has no table ${table}`);
        let rows = DATA[table];
        if (whereCol) {
          if (!(whereCol in rows[0])) throw new Error(`memory engine: table ${table} has no column ${whereCol}`);
          rows = rows.filter((r) => String(r[whereCol]) === whereVal);
        }
        if (limit !== undefined) rows = rows.slice(0, Number(limit));
        if (/^count\(\*\)$/i.test(what)) return { columns: ['count'], rows: [{ count: rows.length }] };
        const columns = what === '*' ? Object.keys(DATA[table][0]) : what.split(',').map((c) => c.trim());
        for (const c of columns) if (!(c in DATA[table][0])) throw new Error(`memory engine: table ${table} has no column ${c}`);
        return { columns, rows: rows.slice(0, maxRows).map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))) };
      } finally {
        stats.active -= 1;
      }
    },
    async blocking() { return structuredClone(blocking); },
    async snapshotSchema() { return structuredClone(SCHEMA); },
  };
}
