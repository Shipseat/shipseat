import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYaml, UnsupportedYaml, toJs, get, entry, items, str } from '../src/yaml.mjs';

const js = (text) => toJs(parseYaml(text));
const unsupported = (text, what) => assert.throws(() => parseYaml(text), (e) => e instanceof UnsupportedYaml && e.what.includes(what) && /^line \d+:/.test(e.message), what);

test('mappings, nesting and plain scalars', () => {
  assert.deepEqual(js('a: 1\nb:\n  c: two\n  d: three words\n'), { a: '1', b: { c: 'two', d: 'three words' } });
});

test('sequences of scalars and of mappings', () => {
  assert.deepEqual(js('- a\n- b\n'), ['a', 'b']);
  assert.deepEqual(js('steps:\n  - name: x\n    run: y\n  - uses: z\n'), { steps: [{ name: 'x', run: 'y' }, { uses: 'z' }] });
});

test('sequence at the same indent as its key', () => {
  assert.deepEqual(js('on:\n  push:\n    branches:\n    - main\n    - dev\n  other: 1\n'), { on: { push: { branches: ['main', 'dev'] }, other: '1' } });
});

test('sequence item with the dash on its own line', () => {
  assert.deepEqual(js('a:\n  -\n    b: 1\n  -\n'), { a: [{ b: '1' }, null] });
});

test('comments are stripped, but not inside quotes or words', () => {
  assert.deepEqual(js('# top\na: 1 # trailing\nb: "x # y"\nc: \'p # q\'\nd: url#frag\n'), { a: '1', b: 'x # y', c: 'p # q', d: 'url#frag' });
});

test('quoted strings: double with escapes, single with doubled quote', () => {
  assert.deepEqual(js('a: "line\\none \\"q\\""\nb: \'it\'\'s\'\nc: "a: b"\n'), { a: 'line\none "q"', b: "it's", c: 'a: b' });
  assert.equal(parseYaml('a: "1"').entries[0].value.quoted, true);
});

test('quoted keys and colons inside values', () => {
  assert.deepEqual(js('"on": push\n\'k y\': v\nrun: echo a:b\nurl: http://x.test/p\n'), { on: 'push', 'k y': 'v', run: 'echo a:b', url: 'http://x.test/p' });
});

test('literal block scalar keeps lines and reports their line numbers', () => {
  const doc = parseYaml('run: |\n  npm ci\n\n    indented\n  npm test\nnext: 1\n');
  const run = get(doc, 'run');
  assert.equal(run.value, 'npm ci\n\n  indented\nnpm test\n');
  assert.deepEqual(run.body.map((b) => b.line), [2, 3, 4, 5]);
  assert.equal(str(get(doc, 'next')), '1');
});

test('folded block scalar and chomping', () => {
  assert.equal(js('a: >\n  one\n  two\n\n  three\n').a, 'one two\nthree\n');
  assert.equal(js('a: |-\n  keep\n').a, 'keep');
  assert.equal(js('a: >-\n  x\n  y\n').a, 'x y');
});

test('block scalar inside a sequence item and an empty block', () => {
  assert.deepEqual(js('- |\n  a\n  b\n- c\n'), ['a\nb\n', 'c']);
  assert.equal(js('a: |\nb: 1\n').a, '');
});

test('flow sequences of scalars and empty collections', () => {
  assert.deepEqual(js('a: [x, "y, z", \'w\']\nb: []\nc: {}\nd: [ ]\n'), { a: ['x', 'y, z', 'w'], b: [], c: {}, d: [] });
});

test('null values, a leading document marker and an empty document', () => {
  assert.deepEqual(js('---\na:\nb: ~\nc: null\n'), { a: null, b: null, c: null });
  assert.equal(js(''), null);
});

test('CRLF line endings and byte order mark', () => {
  assert.deepEqual(js('\uFEFFa: 1\r\nb:\r\n  - x\r\n'), { a: '1', b: ['x'] });
});

test('line numbers are 1-based and exact', () => {
  const doc = parseYaml('a: 1\n\n# c\nb:\n  c: 2\n  d:\n    - x\n');
  assert.equal(entry(doc, 'b').line, 4);
  assert.equal(entry(get(doc, 'b'), 'd').line, 6);
  assert.equal(items(get(get(doc, 'b'), 'd'))[0].line, 7);
});

test('unsupported: anchor, alias, tag, merge key', () => {
  unsupported('a: &x 1\n', 'anchor');
  unsupported('a: *x\n', 'alias');
  unsupported('a: !!str 1\n', 'tag');
  unsupported('a:\n  <<: *x\n', 'merge key');
});

test('unsupported: flow mapping, nested flow, multi-line flow', () => {
  unsupported('a: {b: 1}\n', 'flow mapping');
  unsupported('a: [[1], 2]\n', 'nested flow');
  unsupported('a: [1,\n  2]\n', 'multi-line flow');
});

test('unsupported: multi-line scalars, complex keys, multiple documents, tabs, directives', () => {
  unsupported('a: "one\n  two"\n', 'multi-line quoted');
  unsupported('a: one\n  two\n', 'multi-line plain');
  unsupported('? a\n: b\n', 'complex mapping key');
  unsupported('a: 1\n---\nb: 2\n', 'multiple documents');
  unsupported('a:\n\tb: 1\n', 'tab indentation');
  unsupported('%YAML 1.2\na: 1\n', 'directive');
});

test('unsupported: bad indentation, duplicate keys, bad escapes, bad block header', () => {
  unsupported('a:\n    b: 1\n  c: 2\n', 'inconsistent indentation');
  unsupported('a: 1\na: 2\n', 'duplicate key a');
  unsupported('a: "\\q"\n', 'escape');
  unsupported('a: |zz\n  x\n', 'block scalar header');
  unsupported('a: 1\nplain line\n', 'expected "key: value"');
});

test('the error reports the offending line', () => {
  assert.throws(() => parseYaml('a: 1\nb: 2\nc: &x 3\n'), (e) => e.line === 3);
});
