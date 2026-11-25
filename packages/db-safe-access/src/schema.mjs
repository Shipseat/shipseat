// Schema snapshots: validate, normalise (deterministic, sorted), diff.
//
// SchemaSnapshot = { version: 1, tables: [{
//   name, columns: [{ name, type, nullable }], primaryKey: [col],
//   foreignKeys: [{ columns: [col], references: { table, columns: [col] } }],
//   indexes: [{ name, columns: [col], unique }] }] }

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const strings = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string');

/**
 * Returns error strings; empty means valid.
 * @param {unknown} s
 */
export function validateSnapshot(s) {
  if (!isObj(s)) return ['snapshot must be an object'];
  const e = [];
  if (s.version !== 1) e.push('snapshot.version must be 1');
  if (!Array.isArray(s.tables)) return [...e, 'snapshot.tables must be an array'];
  const seen = new Set();
  s.tables.forEach((t, i) => {
    const w = `tables[${i}]${typeof t?.name === 'string' ? ` (${t.name})` : ''}`;
    if (!isObj(t) || typeof t.name !== 'string' || !t.name) { e.push(`${w}: name required`); return; }
    if (seen.has(t.name)) e.push(`${w}: duplicate table`);
    seen.add(t.name);
    if (!Array.isArray(t.columns) || !t.columns.length) e.push(`${w}: columns must be a non-empty array`);
    else t.columns.forEach((c, j) => {
      if (typeof c?.name !== 'string' || typeof c?.type !== 'string' || typeof c?.nullable !== 'boolean') e.push(`${w}.columns[${j}]: needs name, type, nullable`);
    });
    if (!strings(t.primaryKey ?? [])) e.push(`${w}: primaryKey must be a list of column names`);
    for (const fk of t.foreignKeys ?? []) if (!strings(fk?.columns) || typeof fk?.references?.table !== 'string' || !strings(fk?.references?.columns)) e.push(`${w}: bad foreign key`);
    for (const ix of t.indexes ?? []) if (typeof ix?.name !== 'string' || !strings(ix?.columns) || typeof ix?.unique !== 'boolean') e.push(`${w}: bad index`);
  });
  return e;
}

/**
 * Sorted, fully-populated copy of a snapshot. Same schema in, same bytes out.
 * Columns sort by name (column position is not part of the comparison).
 * @param {object} s
 */
export function normalizeSnapshot(s) {
  const errors = validateSnapshot(s);
  if (errors.length) throw new Error(`invalid schema snapshot: ${errors.join('; ')}`);
  const tables = s.tables.map((t) => ({
    name: t.name,
    columns: t.columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable })).sort(byName),
    primaryKey: [...(t.primaryKey ?? [])],
    foreignKeys: (t.foreignKeys ?? []).map((f) => ({ columns: [...f.columns], references: { table: f.references.table, columns: [...f.references.columns] } }))
      .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
    indexes: (t.indexes ?? []).map((x) => ({ name: x.name, columns: [...x.columns], unique: x.unique })).sort(byName),
  })).sort(byName);
  return { version: 1, tables };
}

function flatten(snapshot) {
  const m = new Map();
  for (const t of normalizeSnapshot(snapshot).tables) {
    m.set(`table ${t.name}`, {});
    for (const c of t.columns) m.set(`column ${t.name}.${c.name}`, { type: c.type, nullable: c.nullable });
    m.set(`primaryKey ${t.name}`, t.primaryKey);
    for (const f of t.foreignKeys) m.set(`foreignKey ${t.name}(${f.columns.join(',')})`, f.references);
    for (const x of t.indexes) m.set(`index ${t.name}.${x.name}`, { columns: x.columns, unique: x.unique });
  }
  return m;
}

/**
 * diffSchema(a, b) -> { equal, added: [path], removed: [path], changed: [{ path, from, to }] }.
 * Paths look like "column orders.qty". Lists are sorted.
 * @param {object} a older snapshot
 * @param {object} b newer snapshot
 */
export function diffSchema(a, b) {
  const fa = flatten(a);
  const fb = flatten(b);
  const added = [...fb.keys()].filter((k) => !fa.has(k)).sort();
  const removed = [...fa.keys()].filter((k) => !fb.has(k)).sort();
  const changed = [...fa.keys()].filter((k) => fb.has(k) && JSON.stringify(fa.get(k)) !== JSON.stringify(fb.get(k)))
    .sort().map((path) => ({ path, from: fa.get(path), to: fb.get(path) }));
  return { equal: !added.length && !removed.length && !changed.length, added, removed, changed };
}

/**
 * Human-readable lines for a diff: "+ path", "- path", "~ path: from -> to".
 * @param {ReturnType<typeof diffSchema>} d
 */
export function formatDiff(d) {
  return [
    ...d.added.map((p) => `+ ${p}`),
    ...d.removed.map((p) => `- ${p}`),
    ...d.changed.map((c) => `~ ${c.path}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`),
  ];
}
