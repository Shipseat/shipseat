import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envAllows, fingerprint, normalise, parseHeader, scanCatalog } from '../src/files.mjs';
import { makeTree } from './helpers.mjs';

test('fingerprint ignores CRLF, lone CR, trailing spaces and trailing blank lines', () => {
  const base = fingerprint('SELECT 1;\nSELECT 2;');
  assert.equal(fingerprint('SELECT 1;\r\nSELECT 2;\r\n'), base);
  assert.equal(fingerprint('SELECT 1;   \nSELECT 2;\t\n\n\n'), base);
  assert.equal(fingerprint('SELECT 1;\rSELECT 2;'), base);
});

test('fingerprint changes on real edits and on leading or inner whitespace', () => {
  const base = fingerprint('SELECT 1;');
  assert.notEqual(fingerprint('SELECT 2;'), base);
  assert.notEqual(fingerprint(' SELECT 1;'), base);
  assert.notEqual(fingerprint('SELECT  1;'), base);
  assert.match(base, /^[0-9a-f]{64}$/);
});

test('normalise returns LF text without trailing whitespace', () => {
  assert.equal(normalise('a  \r\nb\t\r\n'), 'a\nb');
});

test('header: allow list, deny list, no header', () => {
  assert.deepEqual(parseHeader('-- env: dev,test\nSELECT 1;').env, { negate: false, names: ['dev', 'test'] });
  assert.deepEqual(parseHeader('-- env: !prod\nSELECT 1;').env, { negate: true, names: ['prod'] });
  assert.deepEqual(parseHeader('-- env: !prod, !staging\nSELECT 1;').env, { negate: true, names: ['prod', 'staging'] });
  assert.equal(parseHeader('SELECT 1;').env, null);
});

test('header: tolerates spacing, case, blank lines and other comments before it', () => {
  assert.deepEqual(parseHeader('\n-- a note\n--   ENV :  dev ,  test  \nSELECT 1;').env.names, ['dev', 'test']);
  assert.deepEqual(parseHeader('-- env: dev\r\nSELECT 1;').env.names, ['dev']);
});

test('header: errors are reported with line numbers', () => {
  assert.equal(parseHeader('-- env:\nSELECT 1;').errors[0].line, 1);
  assert.match(parseHeader('-- env: dev,\nSELECT 1;').errors[0].message, /empty name/);
  assert.match(parseHeader('-- env: dev,!prod\nSELECT 1;').errors[0].message, /mixes/);
  assert.match(parseHeader('-- env: de v\nSELECT 1;').errors[0].message, /invalid name/);
  assert.match(parseHeader('-- env: dev\n-- env: test\nSELECT 1;').errors[0].message, /duplicate/);
  assert.deepEqual(parseHeader('-- env: dev\n-- env: test\nSELECT 1;').env.names, ['dev']);
});

test('header: an env line after the first statement is flagged and ignored', () => {
  const h = parseHeader('SELECT 1;\n-- env: dev\n');
  assert.equal(h.env, null);
  assert.equal(h.errors[0].line, 2);
  assert.match(h.errors[0].message, /after the first statement/);
});

test('envAllows: no header allows all, allow list, deny list', () => {
  assert.equal(envAllows(null, 'anything'), true);
  const allow = parseHeader('-- env: dev\nx').env;
  assert.equal(envAllows(allow, 'dev'), true);
  assert.equal(envAllows(allow, 'test'), false);
  const deny = parseHeader('-- env: !prod\nx').env;
  assert.equal(envAllows(deny, 'prod'), false);
  assert.equal(envAllows(deny, 'dev'), true);
});

test('scanCatalog orders by kindOrder then number and reports strays', () => {
  const t = makeTree({
    'shop/static-data/001_b.sql': 'x', 'shop/schema/002_b.sql': 'x', 'shop/schema/001_a.sql': 'x', 'shop/schema/notes.txt': 'x', 'shop/stray.sql': 'x', 'shop/other/001_a.sql': 'x',
  });
  try {
    const scan = scanCatalog(t.config, 'shop');
    assert.deepEqual(scan.files.map((f) => f.key), ['schema/001_a.sql', 'schema/002_b.sql', 'static-data/001_b.sql']);
    assert.equal(scan.problems.length, 3);
    assert.ok(scan.problems.some((p) => p.file.endsWith('notes.txt')));
    assert.ok(scan.problems.some((p) => p.message.includes('not in kindOrder')));
  } finally { t.cleanup(); }
});

test('scanCatalog on a missing catalog says it does not exist', () => {
  const t = makeTree();
  try { assert.equal(scanCatalog(t.config, 'nope').exists, false); } finally { t.cleanup(); }
});
