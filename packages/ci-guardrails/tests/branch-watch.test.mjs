import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryWorkTracker, MemoryNotifier, MemoryStatusStore } from '@shipseat/hub/memory';
import { createLogger } from '@shipseat/log';
import { resolveConfig } from '../src/config.mjs';
import { evaluate, runBranchWatch, fileObservationSource, assertObservation, INITIAL_STATE } from '../src/branch-watch.mjs';

const cfg = (o = {}) => resolveConfig(o);
const obs = (conclusion, sha = 'a'.repeat(40), extra = {}) => ({ branch: 'main', sha, conclusion, url: `https://ci.example.test/${sha.slice(0, 4)}`, ...extra });
const sha = (n) => String(n).repeat(40).slice(0, 40);
const types = (r) => r.actions.map((a) => a.type);

test('green stays green on success, with no actions', () => {
  const r = evaluate(undefined, obs('success'), cfg());
  assert.equal(r.state.status, 'green');
  assert.deepEqual(r.actions, []);
});

test('first failure alarms with the default threshold of 1', () => {
  const r = evaluate(INITIAL_STATE, obs('failure'), cfg());
  assert.equal(r.state.status, 'red');
  assert.deepEqual(types(r), ['open-alert']);
  assert.equal(r.actions[0].observation.conclusion, 'failure');
});

test('failuresToAlarm 3: needs three consecutive failures on distinct commits', () => {
  const c = cfg({ failuresToAlarm: 3 });
  let r = evaluate(undefined, obs('failure', sha(1)), c);
  assert.deepEqual([r.state.status, r.actions.length, r.state.failures], ['green', 0, 1]);
  r = evaluate(r.state, obs('failure', sha(2)), c);
  assert.deepEqual([r.state.status, r.actions.length, r.state.failures], ['green', 0, 2]);
  r = evaluate(r.state, obs('failure', sha(3)), c);
  assert.deepEqual([r.state.status, types(r)], ['red', ['open-alert']]);
});

test('flapping: a success resets the failure count before the alarm', () => {
  const c = cfg({ failuresToAlarm: 2 });
  let s = evaluate(undefined, obs('failure', sha(1)), c).state;
  s = evaluate(s, obs('success', sha(2)), c).state;
  assert.equal(s.failures, 0);
  const r = evaluate(s, obs('failure', sha(3)), c);
  assert.deepEqual([r.state.status, r.actions.length], ['green', 0]);
});

test('successesToRecover 2: one success is not enough, a failure in between resets', () => {
  const c = cfg({ successesToRecover: 2 });
  let r = evaluate(undefined, obs('failure', sha(1)), c);
  r = evaluate(r.state, obs('success', sha(2)), c);
  assert.deepEqual([r.state.status, r.actions.length, r.state.successes], ['red', 0, 1]);
  r = evaluate(r.state, obs('failure', sha(3)), c);
  assert.deepEqual([r.state.status, types(r), r.state.successes], ['red', ['update-alert'], 0]);
  r = evaluate(r.state, obs('success', sha(4)), c);
  r = evaluate(r.state, obs('success', sha(5)), c);
  assert.deepEqual([r.state.status, types(r)], ['green', ['close-alert']]);
  assert.equal(r.state.successes, 0);
});

test('red: a new failing commit updates the alert, recovery closes it', () => {
  let r = evaluate(undefined, obs('failure', sha(1)), cfg());
  r = evaluate(r.state, obs('failure', sha(2)), cfg());
  assert.deepEqual(types(r), ['update-alert']);
  r = evaluate(r.state, obs('success', sha(3)), cfg());
  assert.deepEqual([r.state.status, types(r)], ['green', ['close-alert']]);
});

test('replaying the same observation produces no new actions', () => {
  for (const o of [obs('failure'), obs('success')]) {
    const first = evaluate(undefined, o, cfg());
    const again = evaluate(first.state, o, cfg());
    assert.deepEqual(again.actions, []);
    assert.deepEqual(again.state, first.state);
  }
  const red = evaluate(undefined, obs('failure', sha(1)), cfg());
  const closed = evaluate(red.state, obs('success', sha(2)), cfg());
  assert.deepEqual(evaluate(closed.state, obs('success', sha(2)), cfg()).actions, []);
});

test('the same sha failing again after a success on it is a new observation', () => {
  const c = cfg({ successesToRecover: 1 });
  let r = evaluate(undefined, obs('failure', sha(1)), c);
  r = evaluate(r.state, obs('success', sha(1)), c);
  assert.deepEqual(types(r), ['close-alert']);
  r = evaluate(r.state, obs('failure', sha(1)), c);
  assert.deepEqual(types(r), ['open-alert']);
});

test('other branches, cancelled and pending runs change nothing', () => {
  const red = evaluate(undefined, obs('failure', sha(1)), cfg()).state;
  for (const o of [obs('failure', sha(2), { branch: 'feature/x' }), obs('cancelled', sha(3)), obs('pending', sha(4)), obs('success', sha(5), { branch: 'feature/x' })]) {
    const r = evaluate(red, o, cfg());
    assert.deepEqual(r.state, red);
    assert.deepEqual(r.actions, []);
  }
});

test('evaluate does not mutate the previous state', () => {
  const prev = Object.freeze({ ...INITIAL_STATE });
  evaluate(prev, obs('failure'), cfg());
  assert.deepEqual(prev, INITIAL_STATE);
});

test('a configured default branch is honoured', () => {
  const r = evaluate(undefined, obs('failure', sha(1), { branch: 'trunk' }), cfg({ defaultBranch: 'trunk' }));
  assert.deepEqual(types(r), ['open-alert']);
});

test('invalid observations name the bad field', () => {
  assert.throws(() => assertObservation(null), /must be an object/);
  assert.throws(() => assertObservation({ branch: 'main', sha: '', conclusion: 'failure' }), /observation\.sha/);
  assert.throws(() => assertObservation({ branch: '', sha: 'x', conclusion: 'failure' }), /observation\.branch/);
  assert.throws(() => assertObservation({ branch: 'main', sha: 'x', conclusion: 'boom' }), /observation\.conclusion.*boom/);
  assert.throws(() => assertObservation({ branch: 'main', sha: 'x', conclusion: 'failure', url: 5 }), /observation\.url/);
  assert.throws(() => evaluate(undefined, { branch: 'main' }, cfg()), /observation\.sha/);
});

function rig(config = cfg()) {
  const workTracker = new MemoryWorkTracker();
  const notifier = new MemoryNotifier();
  const statusStore = new MemoryStatusStore();
  const lines = [];
  const log = createLogger({ repo: 't', component: 'bw', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const watch = (o) => runBranchWatch({ getObservation: async () => o, workTracker, notifier, statusStore, config, log });
  return { workTracker, notifier, statusStore, lines, watch };
}

test('run: failure opens one labelled item and notifies; replay changes nothing and says so', async () => {
  const { workTracker, notifier, statusStore, lines, watch } = rig();
  const first = await watch(obs('failure', sha(1)));
  assert.equal(first.changed, true);
  const open = (await workTracker.listItems({ labels: ['ci-red'] })).items;
  assert.equal(open.length, 1);
  assert.match(open[0].title, /Default branch main is failing at 1111111/);
  assert.match(open[0].body, /Run: https:\/\/ci\.example\.test\/1111/);
  assert.equal(notifier.sent.length, 1);
  assert.equal(notifier.sent[0].channel, 'ci-alerts');
  assert.equal((await statusStore.get('ci-guardrails/branch-watch')).value.status, 'red');

  const replay = await watch(obs('failure', sha(1)));
  assert.equal(replay.changed, false);
  assert.equal((await workTracker.listItems({ labels: ['ci-red'] })).items.length, 1);
  assert.equal(notifier.sent.length, 1);
  assert.equal(lines.filter((l) => l.event === 'branch-watch.unchanged').length, 1);
});

test('run: a second failing commit updates the same item with a comment', async () => {
  const { workTracker, watch } = rig();
  await watch(obs('failure', sha(1)));
  await watch(obs('failure', sha(2)));
  const items = (await workTracker.listItems({ labels: ['ci-red'] })).items;
  assert.equal(items.length, 1);
  assert.match(items[0].title, /2222222/);
  assert.equal(items[0].comments.length, 1);
  assert.match(items[0].comments[0].body, /Still failing/);
});

test('run: recovery comments, delivers the item and notifies; new failure opens a fresh one', async () => {
  const { workTracker, notifier, watch } = rig();
  await watch(obs('failure', sha(1)));
  await watch(obs('success', sha(2)));
  const all = (await workTracker.listItems({ labels: ['ci-red'] })).items;
  assert.equal(all[0].state, 'delivered');
  assert.match(all[0].comments[0].body, /Recovered/);
  assert.equal(notifier.sent.length, 2);
  assert.match(notifier.sent[1].text, /green again/);
  await watch(obs('failure', sha(3)));
  const after = (await workTracker.listItems({ labels: ['ci-red'] })).items;
  assert.deepEqual(after.map((i) => i.state), ['delivered', 'open']);
});

test('run: an existing open item with the label is found, never duplicated, even with lost state', async () => {
  const { workTracker, notifier, watch } = rig();
  await workTracker.createItem({ title: 'older alert', labels: ['ci-red'] });
  await workTracker.createItem({ title: 'unrelated', labels: ['other'] });
  await watch(obs('failure', sha(1)));
  const items = (await workTracker.listItems({ labels: ['ci-red'] })).items;
  assert.equal(items.length, 1);
  assert.match(items[0].title, /Default branch main is failing/);
  assert.equal(notifier.sent.length, 0, 'no new item, so no new notification');
});

test('run: a claimed item still counts as the open alert', async () => {
  const { workTracker, watch } = rig();
  const item = await workTracker.createItem({ title: 'alert', labels: ['ci-red'] });
  await workTracker.claim(item.id, 'someone');
  await watch(obs('failure', sha(1)));
  assert.equal((await workTracker.listItems({ labels: ['ci-red'] })).items.length, 1);
});

test('run: closing with no open item warns and still saves the state', async () => {
  const { statusStore, lines, watch } = rig();
  await statusStore.put('ci-guardrails/branch-watch', { ...INITIAL_STATE, status: 'red', failures: 1 });
  await watch(obs('success', sha(1)));
  assert.ok(lines.some((l) => l.event === 'branch-watch.alert.missing' && l.level === 'warn'));
  assert.equal((await statusStore.get('ci-guardrails/branch-watch')).value.status, 'green');
});

test('run: label, title template, channel and state key come from config', async () => {
  const config = cfg({ stateKey: 'k/state', alert: { label: 'build-broken', titleTemplate: 'RED {branch} {shortSha} {conclusion}', channel: 'shop-chat' } });
  const { workTracker, notifier, statusStore, watch } = rig(config);
  await watch(obs('failure', sha(1)));
  const items = (await workTracker.listItems({ labels: ['build-broken'] })).items;
  assert.equal(items[0].title, 'RED main 1111111 failure');
  assert.equal(notifier.sent[0].channel, 'shop-chat');
  assert.ok(await statusStore.get('k/state'));
});

test('run: a failing provider surfaces the error and leaves the state unsaved', async () => {
  const { statusStore, notifier, lines, watch } = rig();
  notifier.notify = async () => { throw new Error('chat is down'); };
  await assert.rejects(() => watch(obs('failure', sha(1))), /chat is down/);
  assert.equal(await statusStore.get('ci-guardrails/branch-watch'), null);
  assert.ok(lines.some((l) => l.event === 'branch-watch.fail'));
});

test('run: a retry after a failed notification does not duplicate the item', async () => {
  const { workTracker, notifier, watch } = rig();
  const real = notifier.notify.bind(notifier);
  notifier.notify = async () => { throw new Error('chat is down'); };
  await assert.rejects(() => watch(obs('failure', sha(1))));
  notifier.notify = real;
  await watch(obs('failure', sha(1)));
  assert.equal((await workTracker.listItems({ labels: ['ci-red'] })).items.length, 1);
});

test('file source: reads and validates an observation file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cig-'));
  try {
    const ok = join(dir, 'ok.json');
    writeFileSync(ok, JSON.stringify(obs('failure')));
    assert.equal((await fileObservationSource(ok)()).conclusion, 'failure');
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ branch: 'main', sha: 'x', conclusion: 'weird' }));
    await assert.rejects(fileObservationSource(bad)(), /bad\.json: observation\.conclusion/);
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{nope');
    await assert.rejects(fileObservationSource(broken)(), /cannot read observation file .*broken\.json/);
    await assert.rejects(fileObservationSource(join(dir, 'missing.json'))(), /cannot read observation file .*missing\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
