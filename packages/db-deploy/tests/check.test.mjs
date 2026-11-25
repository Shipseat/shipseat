import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFiles } from '../src/check.mjs';
import { makeTree } from './helpers.mjs';

const msgs = (v) => v.map((x) => x.message);
const run = (files, overrides) => { const t = makeTree(files, overrides); try { return checkFiles(t.config); } finally { t.cleanup(); } };

test('a clean tree has no violations', () => {
  assert.deepEqual(run({ 'shop/schema/001_a.sql': 'SELECT 1;', 'shop/schema/002_b.sql': 'SELECT 2;', 'shop/static-data/001_c.sql': 'SELECT 3;' }), []);
});

test('numbering gaps are reported', () => {
  const v = run({ 'shop/schema/001_a.sql': 'x', 'shop/schema/003_c.sql': 'x' });
  assert.equal(v.length, 1);
  assert.match(v[0].message, /gap: no file number 2/);
});

test('numbering must start at 1', () => {
  assert.match(run({ 'shop/schema/002_a.sql': 'x' })[0].message, /no file number 1/);
});

test('duplicate numbers name both files', () => {
  const v = run({ 'shop/schema/001_a.sql': 'x', 'shop/schema/001_b.sql': 'x' });
  assert.equal(v.length, 1);
  assert.match(v[0].message, /number 1 is also used by 001_a\.sql/);
  assert.ok(v[0].file.endsWith('001_b.sql'));
});

test('numbering is checked per kind', () => {
  assert.deepEqual(run({ 'shop/schema/001_a.sql': 'x', 'shop/static-data/001_a.sql': 'x' }), []);
});

test('bad file names and stray files are reported', () => {
  const v = run({ 'shop/schema/1_a.sql': 'x', 'shop/schema/001_a.txt': 'x', 'shop/schema/001_good.sql': 'x' });
  assert.equal(v.filter((x) => /name must match/.test(x.message)).length, 2);
});

test('empty and whitespace-only files are reported', () => {
  const v = run({ 'shop/schema/001_a.sql': '', 'shop/schema/002_b.sql': ' \n\t\n' });
  assert.deepEqual(msgs(v), ['file is empty', 'file is empty']);
});

test('header problems carry the line number', () => {
  const v = run({ 'shop/schema/001_a.sql': '-- note\n-- env: dev,\nSELECT 1;' });
  assert.equal(v.length, 1);
  assert.equal(v[0].line, 2);
});

test('mixed CRLF and LF is reported, uniform files are not', () => {
  assert.match(run({ 'shop/schema/001_a.sql': 'a;\r\nb;\nc;' })[0].message, /mixed line endings/);
  assert.deepEqual(run({ 'shop/schema/001_a.sql': 'a;\r\nb;\r\n', 'shop/schema/002_b.sql': 'a;\nb;\n' }), []);
});

test('forbidden patterns report every hit with its line and only for their kind', () => {
  const overrides = { forbidden: { schema: ['\\bdrop\\s+table\\b', '\\btruncate\\b'] } };
  const v = run({
    'shop/schema/001_a.sql': 'SELECT 1;\nDROP TABLE customers;\nTRUNCATE orders;',
    'shop/static-data/001_b.sql': 'DROP TABLE x;',
  }, overrides);
  assert.deepEqual(v.map((x) => x.line), [2, 3]);
  assert.match(v[0].message, /forbidden statement in schema/);
});

test('forbidden patterns skip comment lines', () => {
  assert.deepEqual(run({ 'shop/schema/001_a.sql': '-- we never drop table customers\nSELECT 1;' }, { forbidden: { schema: ['drop table'] } }), []);
});

test('a missing catalog directory and a missing engine directory are reported', () => {
  assert.match(run({ 'shop/schema/001_a.sql': 'x' }, { catalogs: ['shop', 'audit'] })[0].message, /catalog directory not found for catalog audit/);
  assert.match(run({ 'shop/schema/001_a.sql': 'x' }, { engine: 'other' })[0].message, /engine directory not found/);
});

test('unknown kind directories are reported', () => {
  assert.match(run({ 'shop/schema/001_a.sql': 'x', 'shop/extras/001_a.sql': 'x' })[0].message, /extras is not in kindOrder/);
});
