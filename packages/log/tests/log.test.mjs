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

test('extra fields cannot replace contract fields', () => {
  const log = createLogger({ repo: 'r', component: 'c', stream: null });
  for (const k of ['ts', 'level', 'repo', 'runId', 'event', 'message', 'protocol']) assert.throws(() => log.info('e', 'm', { [k]: 'x' }), /reserved/);
});

test('every line carries the protocol and a canonical timestamp', () => {
  const s = sink();
  createLogger({ repo: 'r', component: 'c', stream: s }).info('e', 'm');
  assert.equal(s.lines[0].protocol, 1);
  assert.ok(validateLine({ ...s.lines[0], ts: '2026-01-01T00:00:00Z' }).length > 0, 'no milliseconds is not canonical');
  assert.ok(validateLine({ ...s.lines[0], protocol: 2 }).length > 0);
});

test('repo and component are bounded identifiers, never paths', () => {
  for (const bad of ['../x', 'a/b', 'a\b', 'a\nb', '', 'x'.repeat(65)]) assert.throws(() => createLogger({ repo: bad, component: 'c', stream: null }));
});

test('redaction: more token families, url credentials, cycles, getters', () => {
  const cyc = { a: 1 }; cyc.self = cyc;
  const r = redact({
    msg: 'x github_pat_abcdefghijklmnopqrstuvwx y xo' + 'xb-1234567890-abc https://h/p?access_token=abc123&x=1 https://u:pw@host/',
    cyc, get boom() { throw new Error('no'); },
  });
  assert.doesNotMatch(r.msg, /abcdefghijklmnopqrstuvwx|xoxb-1234|abc123|pw@/);
  assert.match(r.msg, /x=1/);
  assert.equal(r.cyc.self, '[unserializable]');
  assert.equal(r.boom, '[getter]');
});

test('pretty output escapes control characters and ansi', () => {
  const out = [];
  createLogger({ repo: 'r', component: 'c', stream: { write: (s) => out.push(s) }, format: 'pretty' }).info('e', 'a\nFORGED \u001b[31mred‮');
  assert.equal(out.join('').split('\n').length, 2);
  assert.doesNotMatch(out[0], /\u001b|‮/);
});
