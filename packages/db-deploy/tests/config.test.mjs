import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS, loadConfig, resolveConfig, validateConfig } from '../src/config.mjs';

test('an empty config gets every default', () => {
  const c = resolveConfig({}, { baseDir: '/base' });
  assert.deepEqual({ ...c, root: DEFAULTS.root }, { ...DEFAULTS, root: DEFAULTS.root });
  assert.ok(c.root.endsWith('db'));
});

test('user values override defaults and defaults are not shared between calls', () => {
  const a = resolveConfig({ catalogs: ['a', 'b'] });
  a.kindOrder.push('x');
  assert.deepEqual(a.catalogs, ['a', 'b']);
  assert.deepEqual(resolveConfig({}).kindOrder, DEFAULTS.kindOrder);
});

test('unknown keys are rejected and named', () => {
  assert.throws(() => resolveConfig({ catalog: ['a'] }, { file: 'x.json' }), /x\.json.*unknown key catalog/s);
});

test('each field is validated', () => {
  const bad = (patch, re) => assert.ok(validateConfig({ ...DEFAULTS, ...patch }).some((m) => re.test(m)), JSON.stringify(patch));
  bad({ root: '' }, /root/);
  bad({ engine: '../x' }, /engine/);
  bad({ catalogs: [] }, /catalogs/);
  bad({ catalogs: ['a', 'a'] }, /duplicates/);
  bad({ catalogs: ['a/b'] }, /catalogs/);
  bad({ kindOrder: 'schema' }, /kindOrder/);
  bad({ productionEnvironments: [1] }, /productionEnvironments/);
  bad({ forbidden: { nope: ['x'] } }, /not in kindOrder/);
  bad({ forbidden: { schema: 'x' } }, /array of regex/);
  bad({ forbidden: { schema: ['('] } }, /bad regex/);
  bad({ ledgerTable: 'a b; drop' }, /ledgerTable/);
  bad({ engineOptions: [] }, /engineOptions/);
});

test('non-object config is rejected', () => {
  assert.throws(() => resolveConfig([], { file: 'x.json' }), /x\.json/);
  assert.deepEqual(validateConfig(null), ['config must be an object']);
});

test('loadConfig resolves root relative to the config file and names the file on errors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'db-deploy-cfg-'));
  try {
    const file = join(dir, 'c.json');
    writeFileSync(file, JSON.stringify({ root: 'sql' }));
    assert.equal(loadConfig(file).root, join(dir, 'sql'));
    writeFileSync(file, '{ nope');
    assert.throws(() => loadConfig(file), /c\.json: not valid JSON/);
    assert.throws(() => loadConfig(join(dir, 'missing.json')), /cannot read config .*missing\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
