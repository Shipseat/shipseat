import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createLogger, validateLine, redact } from '../src/index.mjs';
import { findDirectOutput } from '../src/guard.mjs';

const sink = () => { const lines = []; return { lines, write: (s) => lines.push(JSON.parse(s)) }; };

test('line has all required fields, UTC', () => {
  const s = sink();
  createLogger({ repo: 'r', component: 'c', stream: s }).info('a.b', 'hi');
  assert.deepEqual(validateLine(s.lines[0]), []);
  assert.match(s.lines[0].ts, /Z$/);
});

test('action emits start then ok with duration, or fail and rethrows', async () => {
  const s = sink();
  const log = createLogger({ repo: 'r', component: 'c', stream: s });
  await log.action('job', async () => 1);
  await assert.rejects(log.action('bad', async () => { throw new Error('boom'); }), /boom/);
  assert.deepEqual(s.lines.map((l) => l.event), ['job.start', 'job.ok', 'bad.start', 'bad.fail']);
  assert.equal(typeof s.lines[1].durationMs, 'number');
});

test('secrets and emails are redacted', () => {
  const s = sink();
  createLogger({ repo: 'r', component: 'c', stream: s }).info('x', 'mail person@example.com', { apiKey: 'abc', note: 'Bearer abcdefghijklmnop' });
  const l = s.lines[0];
  assert.equal(l.apiKey, '[redacted]');
  assert.equal(l.message, 'mail [email]');
  assert.equal(l.note, '[redacted]');
  assert.equal(redact({ nested: { password: 'p' } }).nested.password, '[redacted]');
});

test('missing repo or bad level is rejected', () => {
  assert.throws(() => createLogger({ component: 'c' }));
  assert.ok(validateLine({ level: 'loud' }).length > 0);
});

test('this package has no direct console output', () => {
  const dir = fileURLToPath(new URL('../src', import.meta.url));
  assert.deepEqual(findDirectOutput(dir, { allow: ['src/index.mjs'] }), []);
});
