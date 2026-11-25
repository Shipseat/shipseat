import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { MemoryWorkTracker } from '@shipseat/hub/memory';
import { runStep, runWatch, loadState } from '../src/step.mjs';
import { observe } from '../src/observe.mjs';
import { makeWorld } from './helpers.mjs';

const run = (w, extra = {}) => runStep({ id: w.changeId, config: w.config, providers: w.providers, log: w.log, ...extra });
const okFixer = (w, { push = true } = {}) => async () => {
  if (push) await w.push();
  return { ok: true, exitCode: 0, timedOut: false, output: '' };
};

test('dry run is the default: plans, changes nothing, stores nothing', async () => {
  const w = await makeWorld({ autoMerge: true });
  await w.review.submitReview(w.changeId, { sha: (await w.view()).headSha, verdict: 'approve', reviewer: 'review-bot' });
  const r = await run(w);
  assert.equal(r.dryRun, true);
  assert.equal(r.phase, 'ready-to-merge');
  assert.deepEqual(r.actions.map((a) => a.type), ['label', 'notify', 'merge']);
  assert.deepEqual(r.executed, []);
  assert.equal(w.calls.merge, 0);
  assert.equal(w.notifier.sent.length, 0);
  assert.equal(await w.statusStore.get(`${w.config.stateKey}/${w.changeId}`), null);
  assert.ok(w.lines.some((l) => l.event === 'autopilot.dry-run'));
  assert.deepEqual((await w.view()).labels, []);
});

test('autoMerge off never calls merge, even when everything else is green', async () => {
  const w = await makeWorld();
  await w.submit('approve');
  const r = await run(w, { execute: true });
  assert.equal(r.phase, 'ready-to-merge');
  assert.equal(w.calls.merge, 0);
  assert.equal((await w.view()).state, 'open');
  assert.deepEqual((await w.view()).labels, ['ready-to-merge']);
  assert.equal(w.notifier.sent.length, 1);
  assert.match(w.notifier.sent[0].text, /ready to merge by a human \(autoMerge is off\)/);
});

test('autoMerge on merges the reviewed sha and records the merged state', async () => {
  const w = await makeWorld({ autoMerge: true });
  await w.submit('approve');
  const r = await run(w, { execute: true });
  assert.equal(w.calls.merge, 1);
  assert.equal((await w.view()).state, 'merged');
  assert.equal(r.phase, 'merged');
  assert.equal((await loadState(w.config, w.statusStore, w.changeId)).state.phase, 'merged');
  assert.ok(w.notifier.sent.some((m) => /merged .* as merge-bot/.test(m.text)));
  const again = await run(w, { execute: true });
  assert.equal(again.phase, 'merged');
  assert.equal(w.calls.merge, 1);
});

test('provider without the merge capability stops at ready-to-merge', async () => {
  const w = await makeWorld({ autoMerge: true }, { merge: false });
  await w.submit('approve');
  const r = await run(w, { execute: true });
  assert.equal(r.phase, 'ready-to-merge');
  assert.match(r.reason, /no merge capability/);
  assert.ok(!r.actions.some((a) => a.type === 'merge'));
  assert.equal((await w.view()).state, 'open');
});

test('a denied path keeps an approved change for a human', async () => {
  const w = await makeWorld({ autoMerge: true }, { files: ['.github/workflows/ci.yml'] });
  await w.submit('approve');
  const r = await run(w, { execute: true });
  assert.equal(r.phase, 'ready-to-merge');
  assert.match(r.reason, /denyPaths matched/);
  assert.equal(w.calls.merge, 0);
});

test('the full walk: failing checks, fixer, review, approval, ready', async () => {
  const w = await makeWorld({}, { checks: 'failing' });
  const first = await run(w, { execute: true, runFixer: okFixer(w) });
  assert.deepEqual(first.executed, ['run-fixer']);
  w.observer.set(w.changeId, { checks: 'passing' });
  const second = await run(w, { execute: true });
  assert.equal(second.phase, 'waiting-review');
  assert.deepEqual((await w.view()).labels, ['needs-review']);
  await w.submit('approve');
  const third = await run(w, { execute: true });
  assert.equal(third.phase, 'ready-to-merge');
  assert.deepEqual((await w.view()).labels, ['ready-to-merge']);
});

test('a stale approval is ignored after a new push', async () => {
  const w = await makeWorld({ autoMerge: true });
  await w.submit('approve');
  await w.push();
  const r = await run(w, { execute: true });
  assert.equal(r.phase, 'waiting-review');
  assert.equal(w.calls.merge, 0);
});

test('replaying the same observation executes nothing and says so', async () => {
  const w = await makeWorld();
  await w.submit('approve');
  await run(w, { execute: true });
  const sent = w.notifier.sent.length;
  const labelsBefore = (await w.view()).labels;
  const again = await run(w, { execute: true });
  assert.deepEqual(again.actions, []);
  assert.deepEqual(again.executed, []);
  assert.equal(w.notifier.sent.length, sent);
  assert.deepEqual((await w.view()).labels, labelsBefore);
  assert.ok(w.lines.some((l) => l.event === 'autopilot.unchanged'));
});

test('every executed action is logged with the change id and head sha', async () => {
  const w = await makeWorld();
  await w.submit('approve');
  await run(w, { execute: true });
  const sha = (await w.view()).headSha;
  const actionLines = w.lines.filter((l) => /^autopilot\.action\..*\.ok$/.test(l.event));
  assert.equal(actionLines.length, 2);
  for (const l of actionLines) { assert.equal(l.change, w.changeId); assert.equal(l.sha, sha); }
});

test('kill switch: nothing executes and autopilot.halted is logged', async () => {
  const w = await makeWorld({ autoMerge: true });
  await w.submit('approve');
  writeFileSync(w.config.stopFile, 'stop');
  const r = await run(w, { execute: true });
  assert.equal(r.halted, true);
  assert.deepEqual(r.executed, []);
  assert.equal(w.calls.merge, 0);
  assert.equal(w.notifier.sent.length, 0);
  assert.equal(await w.statusStore.get(`${w.config.stateKey}/${w.changeId}`), null);
  const halted = w.lines.filter((l) => l.event === 'autopilot.halted');
  assert.equal(halted.length, 1);
  assert.equal(halted[0].level, 'warn');
});

test('two loops cannot both act: the revision check blocks the second', async () => {
  const w = await makeWorld();
  await w.submit('approve');
  let gets = 0;
  let release;
  const barrier = new Promise((r) => { release = r; });
  const store = w.statusStore;
  const racing = { ...w.providers, statusStore: {
    get: async (k) => { const v = await store.get(k); gets += 1; if (gets === 2) release(); await barrier; return v; },
    put: (k, v, o) => store.put(k, v, o), list: (p, o) => store.list(p, o),
  } };
  const [a, b] = await Promise.all([run(w, { execute: true, providers: racing }), run(w, { execute: true, providers: racing })]);
  assert.equal([a, b].filter((r) => r.contended).length, 1);
  assert.equal(w.notifier.sent.length, 1);
  assert.deepEqual((await w.view()).labels, ['ready-to-merge']);
  assert.ok(w.lines.some((l) => l.event === 'autopilot.contended'));
});

test('a failing fixer counts as a failed attempt and the loop stops after the limit', async () => {
  const w = await makeWorld({ maxFixAttempts: 3 }, { checks: 'failing' });
  let calls = 0;
  const failing = async () => { calls += 1; return { ok: false, exitCode: 1, timedOut: false, output: 'boom', error: 'fixer fixer-stub exited with 1' }; };
  for (let i = 1; i <= 3; i++) {
    const r = await run(w, { execute: true, runFixer: failing });
    assert.equal(r.failed.length, 1, `pass ${i}`);
    assert.match(r.failed[0], /run-fixer: fixer fixer-stub exited with 1/);
    assert.equal((await loadState(w.config, w.statusStore, w.changeId)).state.attempts, i);
  }
  const fourth = await run(w, { execute: true, runFixer: failing });
  assert.equal(calls, 3);
  assert.equal(fourth.phase, 'needs-human');
  assert.deepEqual(fourth.executed, ['label', 'notify', 'give-up']);
  assert.deepEqual((await w.view()).labels, ['needs-human']);
  assert.match(w.notifier.sent.at(-1).text, /needs a human: 3 fix attempts used/);
  const fifth = await run(w, { execute: true, runFixer: failing });
  assert.equal(calls, 3);
  assert.deepEqual(fifth.actions, []);
});

test('a fixer timeout is a failed attempt too', async () => {
  const w = await makeWorld({}, { checks: 'failing' });
  const timeout = async () => ({ ok: false, exitCode: null, timedOut: true, output: '', error: 'fixer fixer-stub timed out after 1000 ms' });
  const r = await run(w, { execute: true, runFixer: timeout });
  assert.match(r.failed[0], /timed out/);
  assert.equal((await loadState(w.config, w.statusStore, w.changeId)).state.attempts, 1);
  assert.ok(w.lines.some((l) => l.event === 'autopilot.action.run-fixer.fail' && l.level === 'error'));
});

test('a fixer that exits cleanly without moving the head is a failed attempt', async () => {
  const w = await makeWorld({}, { checks: 'failing' });
  const r = await run(w, { execute: true, runFixer: okFixer(w, { push: false }) });
  assert.match(r.failed[0], /head did not move/);
  const again = await run(w, { execute: true, runFixer: okFixer(w, { push: false }) });
  assert.equal((await loadState(w.config, w.statusStore, w.changeId)).state.attempts, 2);
  assert.equal(again.failed.length, 1);
});

test('a fixer that succeeds is not run again while the same head still fails', async () => {
  const w = await makeWorld({}, { checks: 'failing' });
  await run(w, { execute: true, runFixer: okFixer(w) });
  w.observer.set(w.changeId, { checks: 'failing' });
  let calls = 0;
  const r = await run(w, { execute: true, runFixer: async () => { calls += 1; return { ok: true }; } });
  assert.equal(r.phase, 'fixing');
  assert.equal(calls, 1);
});

test('a failed merge is reported and not retried on the same sha', async () => {
  const w = await makeWorld({ autoMerge: true });
  await w.submit('approve');
  let attempts = 0;
  const providers = { ...w.providers, changeReview: { ...w.providers.changeReview, merge: async () => { attempts += 1; throw new Error('base branch is protected'); } } };
  const first = await run(w, { execute: true, providers });
  assert.match(first.failed[0], /merge: base branch is protected/);
  const second = await run(w, { execute: true, providers });
  assert.equal(attempts, 1);
  assert.deepEqual(second.failed, []);
  assert.equal(second.phase, 'ready-to-merge');
});

test('give-up comments on the linked work item when a tracker is provided', async () => {
  const w = await makeWorld({ maxFixAttempts: 0 }, { checks: 'failing' });
  const workTracker = new MemoryWorkTracker();
  const item = await workTracker.createItem({ title: 'Cart bug' });
  w.observer.set(w.changeId, { workItemId: item.id });
  await run(w, { execute: true, providers: { ...w.providers, workTracker } });
  const after = await workTracker.getItem(item.id);
  assert.equal(after.comments.length, 1);
  assert.match(after.comments[0].body, /stopped on change/);
});

test('observe maps reviews and reports merge capability', async () => {
  const w = await makeWorld({}, { merge: false });
  await w.submit('request-changes', 'review-bot');
  const o = await observe(w.changeId, w.providers);
  assert.equal(o.canMerge, false);
  assert.deepEqual(o.reviews.map((r) => [r.decision, r.by]), [['request-changes', 'review-bot']]);
  assert.equal(o.base, 'main');
});

test('observe rejects an observer that returns an unknown check status, naming the change', async () => {
  const w = await makeWorld();
  w.observer.set(w.changeId, { checks: 'green' });
  await assert.rejects(observe(w.changeId, w.providers), /checks=green for change 1/);
});

test('an unknown change fails the step and logs the failure', async () => {
  const w = await makeWorld();
  await assert.rejects(runStep({ id: '99', config: w.config, providers: w.providers, log: w.log }), /change 99/);
  assert.ok(w.lines.some((l) => l.event === 'autopilot.step.fail' && l.change === '99'));
});

test('watch --once steps every listed change; a failing change is logged and skipped', async () => {
  const w = await makeWorld();
  w.observer.set('404', {});
  const r = await runWatch({ config: w.config, providers: w.providers, log: w.log, once: true });
  assert.equal(r.cycles, 1);
  assert.equal(r.errors, 1);
  assert.equal(r.results.length, 1);
  assert.ok(w.lines.some((l) => l.event === 'autopilot.watch.change-failed' && l.change === '404'));
});

test('watch loops with the configured interval until aborted', async () => {
  const w = await makeWorld({ intervalSeconds: 5 });
  const ac = new AbortController();
  const waits = [];
  const sleepFn = async (ms) => { waits.push(ms); if (waits.length === 2) ac.abort(); };
  const r = await runWatch({ config: w.config, providers: w.providers, log: w.log, signal: ac.signal, sleepFn });
  assert.deepEqual(waits, [5000, 5000]);
  assert.equal(r.cycles, 2);
});

test('watch stops without waiting when the signal is already aborted after a cycle', async () => {
  const w = await makeWorld();
  const ac = new AbortController();
  ac.abort();
  const r = await runWatch({ config: w.config, providers: w.providers, log: w.log, signal: ac.signal, sleepFn: async () => { throw new Error('must not sleep'); } });
  assert.equal(r.cycles, 1);
});
