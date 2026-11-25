import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, initialState, evaluateGate, approvalsFor, assertObservation } from '../src/decide.mjs';
import { testConfig } from './helpers.mjs';

const cfg = (o) => testConfig(o).config;
const obs = (o = {}) => ({ id: '7', headSha: 'aaa111', base: 'main', checks: 'passing', reviews: [], mergeable: true, labels: [], draft: false, files: ['src/cart.txt'], changeState: 'open', canMerge: true, ...o });
const approve = (o = {}) => ({ sha: 'aaa111', decision: 'approve', by: 'review-bot', ...o });
const types = (r) => r.actions.map((a) => a.type);
const step = (state, o, c) => decide(state, o, c);

test('pending checks wait', () => {
  const r = step(initialState(), obs({ checks: 'pending' }), cfg());
  assert.equal(r.state.phase, 'waiting-checks');
  assert.deepEqual(r.actions, []);
});

test('failing checks run the fixer and count an attempt', () => {
  const r = step(initialState(), obs({ checks: 'failing' }), cfg());
  assert.equal(r.state.phase, 'fixing');
  assert.equal(r.state.attempts, 1);
  assert.deepEqual(types(r), ['run-fixer']);
});

test('passing checks with no review request a review once', () => {
  const r1 = step(initialState(), obs(), cfg());
  assert.equal(r1.state.phase, 'waiting-review');
  assert.deepEqual(types(r1), ['request-review', 'label']);
  assert.deepEqual(r1.actions[1].add, ['needs-review']);
  const r2 = step(r1.state, obs(), cfg());
  assert.deepEqual(r2.actions, []);
});

test('approval for this sha with autoMerge off ends at ready-to-merge, never merge', () => {
  const r = step(initialState(), obs({ reviews: [approve()] }), cfg());
  assert.equal(r.state.phase, 'ready-to-merge');
  assert.deepEqual(types(r), ['label', 'notify']);
  assert.match(r.state.reason, /autoMerge is off/);
});

test('approval with autoMerge on and every gate passing merges', () => {
  const r = step(initialState(), obs({ reviews: [approve()] }), cfg({ autoMerge: true }));
  assert.deepEqual(types(r), ['label', 'notify', 'merge']);
  assert.equal(r.state.reason, 'every merge gate passed');
});

test('stale approval for an older sha is ignored and a new push resets review state', () => {
  const c = cfg({ autoMerge: true });
  const first = step(initialState(), obs({ reviews: [approve()] }), c);
  const pushed = step(first.state, obs({ headSha: 'bbb222', reviews: [approve()] }), c);
  assert.equal(pushed.state.phase, 'waiting-review');
  assert.deepEqual(types(pushed), ['label', 'request-review', 'label']);
  assert.deepEqual(pushed.actions[0], { type: 'label', add: [], remove: ['ready-to-merge'] });
  assert.ok(!types(pushed).includes('merge'));
  assert.equal(pushed.state.mergeRequestedSha, 'aaa111');
  assert.deepEqual(approvalsFor(obs({ headSha: 'bbb222', reviews: [approve()] }), c), []);
});

test('request-changes on the current sha is a failed attempt and runs the fixer', () => {
  const r = step(initialState(), obs({ reviews: [approve({ decision: 'request-changes', by: 'review-bot' })] }), cfg());
  assert.equal(r.state.attempts, 1);
  assert.deepEqual(types(r), ['run-fixer']);
  assert.match(r.actions[0].reason, /changes requested by review-bot/);
});

test('request-changes on an older sha is ignored', () => {
  const r = step(initialState(), obs({ reviews: [{ sha: 'old', decision: 'request-changes', by: 'review-bot' }] }), cfg());
  assert.equal(r.state.attempts, 0);
  assert.equal(r.state.phase, 'waiting-review');
});

test('a later approval by the same reviewer replaces their earlier request-changes', () => {
  const reviews = [approve({ decision: 'request-changes' }), approve()];
  assert.equal(approvalsFor(obs({ reviews }), cfg()).length, 1);
  assert.ok(!evaluateGate(obs({ reviews, checks: 'passing' }), cfg({ autoMerge: true })).reasons.some((r) => /changes requested/.test(r)));
});

test('the author identity cannot approve its own change', () => {
  const r = step(initialState(), obs({ reviews: [approve({ by: 'author-bot' })] }), cfg({ autoMerge: true }));
  assert.equal(r.state.phase, 'waiting-review');
  assert.ok(!types(r).includes('merge'));
});

test('requiredApprovals of two needs two distinct approvers', () => {
  const c = cfg({ requiredApprovals: 2, autoMerge: true });
  const one = step(initialState(), obs({ reviews: [approve(), approve()] }), c);
  assert.equal(one.state.phase, 'waiting-review');
  const two = step(initialState(), obs({ reviews: [approve(), approve({ by: 'second-reviewer' })] }), c);
  assert.equal(two.state.phase, 'ready-to-merge');
  assert.ok(types(two).includes('merge'));
});

test('draft and hold changes are stopped and do nothing', () => {
  const draft = step(initialState(), obs({ draft: true, checks: 'failing' }), cfg());
  assert.equal(draft.state.phase, 'stopped');
  assert.deepEqual(draft.actions, []);
  const hold = step(initialState(), obs({ labels: ['hold'], reviews: [approve()] }), cfg({ autoMerge: true }));
  assert.equal(hold.state.phase, 'stopped');
  assert.deepEqual(hold.actions, []);
});

test('a stopped change resumes when the hold label is removed', () => {
  const c = cfg();
  const held = step(initialState(), obs({ labels: ['hold'] }), c);
  const freed = step(held.state, obs(), c);
  assert.equal(freed.state.phase, 'waiting-review');
});

test('a ready change that gets a hold label drops the ready label', () => {
  const c = cfg();
  const ready = step(initialState(), obs({ reviews: [approve()] }), c);
  const held = step(ready.state, obs({ reviews: [approve()], labels: ['hold'] }), c);
  assert.deepEqual(held.actions, [{ type: 'label', add: [], remove: ['ready-to-merge'] }]);
});

test('closed and externally merged changes', () => {
  assert.equal(step(initialState(), obs({ changeState: 'closed' }), cfg()).state.phase, 'stopped');
  assert.equal(step(initialState(), obs({ changeState: 'merged' }), cfg()).state.phase, 'merged');
});

test('merged and needs-human are terminal', () => {
  const c = cfg();
  for (const phase of ['merged', 'needs-human']) {
    const r = step({ ...initialState(), phase }, obs({ checks: 'failing' }), c);
    assert.equal(r.state.phase, phase);
    assert.deepEqual(r.actions, []);
  }
});

test('conflicts count as a failure the fixer must resolve', () => {
  const r = step(initialState(), obs({ mergeable: false }), cfg());
  assert.deepEqual(types(r), ['run-fixer']);
  assert.match(r.actions[0].reason, /conflicts/);
});

test('attempts reach the limit: the fourth failure labels needs-human, notifies, gives up', () => {
  const c = cfg();
  let state = initialState();
  for (let i = 1; i <= 3; i++) {
    const r = step(state, obs({ headSha: `sha${i}`, checks: 'failing' }), c);
    assert.deepEqual(types(r), ['run-fixer'], `attempt ${i}`);
    assert.equal(r.state.attempts, i);
    state = r.state;
  }
  const last = step(state, obs({ headSha: 'sha4', checks: 'failing' }), c);
  assert.equal(last.state.phase, 'needs-human');
  assert.deepEqual(types(last), ['label', 'notify', 'give-up']);
  assert.deepEqual(last.actions[0].add, ['needs-human']);
  const after = step(last.state, obs({ headSha: 'sha5', checks: 'failing' }), c);
  assert.deepEqual(after.actions, []);
  assert.equal(after.state.attempts, 4);
});

test('maxFixAttempts 0 and a missing fixer both go straight to needs-human', () => {
  assert.equal(step(initialState(), obs({ checks: 'failing' }), cfg({ maxFixAttempts: 0 })).state.phase, 'needs-human');
  const noFixer = step(initialState(), obs({ checks: 'failing' }), cfg({ fixer: { command: null } }));
  assert.equal(noFixer.state.phase, 'needs-human');
  assert.match(noFixer.state.reason, /no fixer configured/);
});

test('replay of the same observation produces no new actions in every phase', () => {
  const c = cfg({ autoMerge: true });
  const cases = [
    obs({ checks: 'pending' }),
    obs({ checks: 'failing' }),
    obs({ reviews: [approve({ decision: 'request-changes' })] }),
    obs(),
    obs({ reviews: [approve()] }),
    obs({ draft: true }),
    obs({ mergeable: false }),
  ];
  for (const o of cases) {
    const first = step(initialState(), o, c);
    const again = step(first.state, o, c);
    assert.deepEqual(again.actions, [], `replay of ${first.state.phase}`);
    assert.deepEqual(again.state, first.state);
  }
});

test('gate: every condition passes and fails on its own', () => {
  const base = obs({ reviews: [approve()] });
  const on = cfg({ autoMerge: true });
  assert.deepEqual(evaluateGate(base, on), { ok: true, reasons: [] });
  const fails = [
    [cfg(), base, /autoMerge is off/],
    [on, { ...base, canMerge: false }, /no merge capability/],
    [on, { ...base, checks: 'pending' }, /checks are pending/],
    [on, { ...base, checks: 'failing' }, /checks are failing/],
    [on, { ...base, reviews: [] }, /0 of 1 required approvals/],
    [cfg({ autoMerge: true, requiredApprovals: 2 }), base, /1 of 2 required approvals/],
    [on, { ...base, labels: ['hold'] }, /label hold is set/],
    [on, { ...base, base: 'release' }, /base branch release is not in mergeBranches/],
    [on, { ...base, files: ['.github/workflows/ci.yml'] }, /denyPaths matched: \.github/],
    [on, { ...base, files: undefined }, /file list unavailable/],
    [on, { ...base, draft: true }, /draft/],
    [on, { ...base, mergeable: false }, /conflicts/],
    [on, { ...base, reviews: [approve(), approve({ decision: 'request-changes', by: 'other-reviewer' })] }, /changes requested by other-reviewer/],
  ];
  for (const [c, o, re] of fails) {
    const g = evaluateGate(o, c);
    assert.equal(g.ok, false);
    assert.ok(g.reasons.some((x) => re.test(x)), `expected ${re} in ${g.reasons.join(' | ')}`);
  }
});

test('a failed gate gives ready-to-merge with the reason, never a merge', () => {
  const gates = [
    [{ autoMerge: true, denyPaths: ['src/**'] }, obs({ reviews: [approve()] }), /denyPaths/],
    [{ autoMerge: true, mergeBranches: ['release'] }, obs({ reviews: [approve()] }), /not in mergeBranches/],
    [{ autoMerge: true }, obs({ reviews: [approve()], canMerge: false }), /no merge capability/],
    [{ autoMerge: true }, obs({ reviews: [approve()], files: undefined }), /file list unavailable/],
  ];
  for (const [over, o, re] of gates) {
    const r = step(initialState(), o, cfg(over));
    assert.equal(r.state.phase, 'ready-to-merge');
    assert.match(r.state.reason, re);
    assert.ok(!types(r).includes('merge'));
  }
});

test('invalid observations name the bad field', () => {
  assert.throws(() => assertObservation(obs({ checks: 'green' })), /invalid observation for change 7: checks must be one of/);
  assert.throws(() => assertObservation(obs({ headSha: '' })), /headSha/);
  assert.throws(() => assertObservation(obs({ reviews: null })), /reviews/);
  assert.throws(() => assertObservation(obs({ labels: null })), /labels/);
  assert.throws(() => assertObservation(obs({ files: 'x' })), /files/);
  assert.throws(() => assertObservation(null), /must be an object/);
  assert.throws(() => decide(initialState(), obs({ id: '' }), cfg()), /id must be/);
});
