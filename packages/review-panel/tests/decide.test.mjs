import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, RULES } from '../src/decide.mjs';
import { resolveConfig } from '../src/config.mjs';

const v = (id, verdict, findings = [], weight) => ({ reviewerId: id, status: 'ok', verdict, findings, weight });
const down = (id, reason = 'timeout') => ({ reviewerId: id, status: 'unavailable', reason });
const blk = { severity: 'blocker', file: 'a.js', message: 'bad' };
const major = { severity: 'major', file: 'a.js', message: 'meh' };
const cfg = (extra) => resolveConfig(extra);
const dec = (verdicts, extra) => decide(verdicts, cfg(extra)).decision;

test('every rule has a description', () => {
  assert.deepEqual(Object.keys(RULES).sort(), ['any-block', 'majority', 'quorum', 'unanimous', 'weighted']);
  for (const text of Object.values(RULES)) assert.ok(text.length > 10);
});

test('unanimous: approve, block, comment', () => {
  assert.equal(dec([v('a', 'approve'), v('b', 'approve')], { rule: 'unanimous' }), 'approve');
  assert.equal(dec([v('a', 'approve'), v('b', 'request-changes')], { rule: 'unanimous' }), 'block');
  assert.equal(dec([v('a', 'approve'), v('b', 'comment')], { rule: 'unanimous' }), 'needs-human');
});

test('majority: approve, block, tie', () => {
  const rule = { rule: 'majority' };
  assert.equal(dec([v('a', 'approve'), v('b', 'approve'), v('c', 'request-changes')], rule), 'approve');
  assert.equal(dec([v('a', 'approve'), v('b', 'request-changes'), v('c', 'request-changes')], rule), 'block');
  const tie = decide([v('a', 'approve'), v('b', 'request-changes')], cfg(rule));
  assert.equal(tie.decision, 'needs-human');
  assert.match(tie.reasons.join(' '), /tie/);
  assert.equal(dec([v('a', 'approve'), v('b', 'comment'), v('c', 'comment')], rule), 'needs-human');
});

test('any-block: approve and block', () => {
  assert.equal(dec([v('a', 'approve'), v('b', 'comment', [major])], { rule: 'any-block' }), 'approve');
  assert.equal(dec([v('a', 'approve'), v('b', 'request-changes')], { rule: 'any-block' }), 'block');
});

test('quorum: approve, block, short of quorum without objection', () => {
  const rule = { rule: 'quorum', quorum: 2 };
  const three = (...vs) => dec(vs.map((x, i) => v(`r${i}`, x)), rule);
  assert.equal(three('approve', 'approve', 'request-changes'), 'approve');
  assert.equal(three('approve', 'request-changes', 'request-changes'), 'block');
  assert.equal(three('approve', 'comment', 'comment'), 'needs-human');
});

test('weighted: approve, block, tie', () => {
  const rule = { rule: 'weighted', threshold: 2 };
  assert.equal(dec([v('a', 'approve', [], 3), v('b', 'request-changes', [], 1)], rule), 'approve');
  assert.equal(dec([v('a', 'approve', [], 1), v('b', 'request-changes', [], 3)], rule), 'block');
  assert.equal(dec([v('a', 'approve', [], 1), v('b', 'approve', [], 1)], rule), 'needs-human');
});

test('weighted: config weights win over reviewer weights', () => {
  const reviewers = [{ id: 'a', provider: 'p', model: 'm' }, { id: 'b', provider: 'p', model: 'm' }];
  const c = { reviewers, rule: 'weighted', threshold: 2, weights: { a: 5 } };
  assert.equal(dec([v('a', 'approve', [], 1), v('b', 'request-changes')], c), 'approve');
});

test('unavailable: block by default under every rule', () => {
  for (const rule of Object.keys(RULES)) {
    const r = decide([v('a', 'approve'), down('b')], cfg({ rule, quorum: 1, threshold: 0 }));
    assert.equal(r.decision, 'block', rule);
    assert.match(r.reasons[0], /b \(timeout\)/);
  }
});

test('unavailable: retry-then-block behaves like block in decide', () => {
  assert.equal(dec([v('a', 'approve'), down('b')], { onUnavailable: 'retry-then-block' }), 'block');
});

test('unavailable: ignore drops the reviewer and says so', () => {
  const r = decide([v('a', 'approve'), down('b')], cfg({ onUnavailable: 'ignore', rule: 'unanimous' }));
  assert.equal(r.decision, 'approve');
  assert.match(r.reasons[0], /ignored unavailable reviewers: b/);
});

test('unavailable: ignore with nobody left needs a human', () => {
  assert.equal(dec([down('a'), down('b')], { onUnavailable: 'ignore' }), 'needs-human');
  assert.equal(dec([], {}), 'needs-human');
});

test('blocker finding blocks under every rule when blockerOverrides is on', () => {
  for (const rule of Object.keys(RULES)) {
    const r = decide([v('a', 'approve', [blk]), v('b', 'approve')], cfg({ rule, quorum: 1, threshold: 0 }));
    assert.equal(r.decision, 'block', rule);
    assert.match(r.reasons.join(' '), /blocker finding from: a/);
  }
});

test('blocker finding is only a finding when blockerOverrides is off', () => {
  const c = { blockerOverrides: false };
  assert.equal(dec([v('a', 'approve', [blk]), v('b', 'approve')], { ...c, rule: 'unanimous' }), 'approve');
  assert.equal(dec([v('a', 'approve', [blk]), v('b', 'approve')], { ...c, rule: 'any-block' }), 'approve');
});

test('unavailable wins over a blocker, both block', () => {
  assert.equal(dec([v('a', 'approve', [blk]), down('b')], {}), 'block');
});

test('result carries the input verdicts', () => {
  const input = [v('a', 'approve')];
  assert.equal(decide(input, cfg({})).verdicts, input);
});

test('unknown rule throws', () => {
  assert.throws(() => decide([v('a', 'approve')], { rule: 'nope', onUnavailable: 'block' }), /unknown rule nope/);
});
