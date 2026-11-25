import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkExpect, describeFailure, getPath, interpolate, redactValue, UnresolvedReference } from '../src/assert.mjs';

const result = { status: 200, headers: { 'content-type': 'application/json' }, body: { items: [{ id: 'a', n: 3 }, { id: 'b', n: 8 }], name: 'order-77', empty: null } };

test('getPath walks keys, indexes and lower-cases header names', () => {
  assert.deepEqual(getPath(result, 'status'), { found: true, value: 200 });
  assert.deepEqual(getPath(result, 'body.items[1].id'), { found: true, value: 'b' });
  assert.deepEqual(getPath(result, 'headers.Content-Type'), { found: true, value: 'application/json' });
  assert.deepEqual(getPath(result, 'body.empty'), { found: true, value: null });
});

test('getPath reports missing paths without throwing', () => {
  for (const p of ['body.items[5]', 'body.nope', 'body.name.length', 'body.empty.x', '', 'status.x', 'body.items.id']) assert.equal(getPath(result, p).found, false, p);
});

test('getPath does not read inherited properties', () => {
  assert.equal(getPath(result, 'body.constructor').found, false);
  assert.equal(getPath(result, 'body.__proto__').found, false);
});

const CASES = [
  ['equals', 'status', 200, 201],
  ['equals', 'body.items[0]', { id: 'a', n: 3 }, { id: 'a' }],
  ['notEquals', 'status', 404, 200],
  ['contains', 'body.name', 'order', 'invoice'],
  ['contains', 'body.items', { id: 'b', n: 8 }, { id: 'c' }],
  ['matches', 'body.name', '^order-\\d+$', '^invoice'],
  ['matches', 'status', '^2\\d\\d$', '^4'],
  ['lt', 'body.items[0].n', 4, 3],
  ['gt', 'body.items[1].n', 7, 8],
  ['oneOf', 'status', [200, 201], [404, 500]],
  ['exists', 'body.name', true, false],
  ['exists', 'body.nope', false, true],
];

for (const [op, path, good, bad] of CASES) {
  test(`op ${op} on ${path}: passes and fails`, () => {
    assert.equal(checkExpect(result, { path, op, value: good }), null);
    const failure = checkExpect(result, { path, op, value: bad });
    assert.equal(failure.path, path);
    assert.equal(failure.op, op);
    assert.match(describeFailure(failure), new RegExp(path.replace(/[[\]().]/g, '\\$&')));
  });
}

test('exists without a value means present', () => {
  assert.equal(checkExpect(result, { path: 'body.name', op: 'exists' }), null);
  assert.notEqual(checkExpect(result, { path: 'body.nope', op: 'exists' }), null);
});

test('a missing path fails every op except exists, notEquals included', () => {
  for (const op of ['equals', 'notEquals', 'contains', 'matches', 'lt', 'gt', 'oneOf']) {
    assert.deepEqual(checkExpect(result, { path: 'body.nope', op, value: 1 }), { path: 'body.nope', op, expected: 1, actual: '<missing>' });
  }
});

test('lt and gt fail on non-numbers, contains fails on other types', () => {
  assert.notEqual(checkExpect(result, { path: 'body.name', op: 'lt', value: 5 }), null);
  assert.notEqual(checkExpect(result, { path: 'status', op: 'contains', value: 2 }), null);
});

test('an invalid pattern throws and names the path', () => {
  assert.throws(() => checkExpect(result, { path: 'body.name', op: 'matches', value: '(' }), /expect body\.name: invalid pattern/);
});

test('interpolate keeps the type of a lone reference and stringifies embedded ones', () => {
  const vars = { id: 7, name: 'x', obj: { a: 1 } };
  assert.equal(interpolate('{{id}}', vars), 7);
  assert.equal(interpolate('/orders/{{ id }}/{{name}}', vars), '/orders/7/x');
  assert.equal(interpolate('o={{obj}}', vars), 'o={"a":1}');
  assert.deepEqual(interpolate({ a: ['{{id}}', { b: '{{name}}' }], n: 1, z: null }, vars), { a: [7, { b: 'x' }], n: 1, z: null });
});

test('interpolate throws UnresolvedReference naming the reference', () => {
  assert.throws(() => interpolate({ p: '/a/{{missing}}' }, {}), (err) => err instanceof UnresolvedReference && err.refName === 'missing' && /\{\{missing\}\}/.test(err.message));
  assert.throws(() => interpolate('{{toString}}', {}), UnresolvedReference);
});

test('redactValue scrubs literal secrets, secret-looking keys and bearer values', () => {
  const out = redactValue({ note: 'saw abc123SECRET here', password: 'pw', auth: 'Bearer abcdefghijklmnop1234' }, ['abc123SECRET']);
  assert.equal(out.note, 'saw [redacted] here');
  assert.equal(out.password, '[redacted]');
  assert.equal(out.auth, '[redacted]');
  assert.equal(redactValue('x abc123SECRET', ['abc123SECRET']), 'x [redacted]');
  assert.equal(redactValue('plain', []), 'plain');
});
