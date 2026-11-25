import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryCompute } from '@shipseat/hub/memory';
import { ProviderError } from '@shipseat/hub';
import { planPool } from '../src/plan.mjs';
import { runApply, executePlan, drainOne, describeState, loadState } from '../src/apply.mjs';
import { pruneOps } from '../src/state.mjs';
import { harness, makeTmp, demand, runner, SpyCompute } from './helpers.mjs';

const tmp = makeTmp();
after(() => tmp.remove());

const apply = (h, getDemand, extra = {}) => runApply({ ...h, getDemand, execute: true, now: h.now, ...extra });
const opFor = (st, name) => Object.entries(st.ops).find(([k]) => k.endsWith(':' + name))[1];
const stateRunners = async (h) => Object.keys((await h.state()).runners).sort();

test('dry run is the default: nothing is provisioned and nothing is stored', async () => {
  const h = harness();
  const { plan, result } = await runApply({ ...h, getDemand: async () => demand(4), now: h.now });
  assert.equal(plan.actions.length, 1);
  assert.equal(result, null);
  assert.deepEqual(h.compute.calls, []);
  assert.equal(await h.statusStore.get(h.config.stateKey), null);
  assert.ok(h.events().includes('runner-pool.apply.dry-run'));
});

test('execute provisions through compute, checks health, records the runners and the cooldown', async () => {
  const h = harness();
  const { result } = await apply(h, async () => demand(4));
  assert.deepEqual(result.failed, []);
  assert.deepEqual(await stateRunners(h), ['runner-0-0', 'runner-0-1']);
  assert.equal(h.compute.count('provision'), 2);
  assert.equal(h.compute.count('health'), 2);
  const st = await h.state();
  assert.equal(st.opSeq, 1);
  assert.ok(st.lastScaleUpAt);
  assert.ok(Object.values(st.ops).every((o) => o.status === 'done'));
});

test('applying twice does not double-provision, even with no cooldown', async () => {
  const h = harness({ scaleUpCooldownSeconds: 0 });
  const getDemand = async () => demand(2);
  await apply(h, getDemand);
  const second = await apply(h, getDemand);
  assert.equal(second.plan.actions.length, 0);
  assert.equal(h.compute.count('provision'), 2);
  assert.ok(h.events().includes('runner-pool.apply.noop'));
  const version = (await h.statusStore.get(h.config.stateKey)).version;
  await apply(h, getDemand);
  assert.equal((await h.statusStore.get(h.config.stateKey)).version, version, 'a no-op run writes nothing');
});

test('replaying the same plan is refused as stale and touches nothing', async () => {
  const h = harness();
  const d = demand(2);
  const plan = planPool(d, await h.state(), h.config, h.clock);
  const first = await executePlan({ ...h, plan, demand: d, now: h.now });
  const again = await executePlan({ ...h, plan, demand: d, now: h.now });
  assert.equal(first.stopped, null);
  assert.equal(again.stopped, 'stale');
  assert.equal(h.compute.count('provision'), 2);
});

test('two concurrent appliers: one wins, the other gets stale and creates nothing', async () => {
  const h = harness();
  const d = demand(2);
  const plan = planPool(d, await h.state(), h.config, h.clock);
  const [a, b] = await Promise.all([executePlan({ ...h, plan, demand: d, now: h.now }), executePlan({ ...h, plan, demand: d, now: h.now })]);
  assert.deepEqual([a.stopped, b.stopped].sort(), [null, 'stale']);
  assert.equal(h.compute.count('provision'), 2);
  assert.equal((await stateRunners(h)).length, 2);
});

test('a state revision that moves mid-apply stops the applier', async () => {
  const h = harness();
  const d = demand(2);
  const plan = planPool(d, await h.state(), h.config, h.clock);
  let provisioned = 0;
  h.compute = new (class extends MemoryCompute {
    async provision(spec) {
      provisioned += 1;
      if (provisioned === 1) await h.statusStore.put(h.config.stateKey, { ...(await h.state()), note: 'someone else' });
      return super.provision(spec);
    }
  })();
  const r = await executePlan({ ...h, plan, demand: d, now: h.now });
  assert.equal(r.stopped, 'stale');
  assert.equal(provisioned, 1, 'no second machine after the state moved');
  assert.ok(h.lines.some((l) => l.event === 'runner-pool.apply.stale' && /may be unrecorded/.test(l.message)));
});

test('partial failure: the failed provision is not counted, the successful one is', async () => {
  const h = harness();
  h.compute = new (class extends SpyCompute {
    async provision(spec) { if (spec.name.endsWith('-1')) throw new ProviderError('fatal', 'quota exceeded'); return super.provision(spec); }
  })();
  const { result } = await apply(h, async () => demand(4));
  assert.deepEqual(await stateRunners(h), ['runner-0-0']);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].error, /quota exceeded/);
  const st = await h.state();
  assert.equal(opFor(st, 'runner-0-1').status, 'failed');
  assert.equal(st.spend.runners, 1);
  assert.equal(describeState(st, h.config, h.clock).unconfirmedOps.length, 0);
});

test('a runner that is unhealthy right after provisioning is removed and not counted', async () => {
  const h = harness();
  h.compute = new (class extends SpyCompute { async health() { return { healthy: false }; } })();
  const { result } = await apply(h, async () => demand(2));
  assert.deepEqual(await stateRunners(h), []);
  assert.equal(result.failed.length, 2);
  assert.match(result.failed[0].error, /runner-0-0 was not healthy/);
  assert.equal(h.compute.count('destroy'), 2);
});

test('a provision that hangs hits the action timeout and is recorded as unknown, not counted', async () => {
  const h = harness({ actionTimeoutSeconds: 0.05 });
  h.compute = new (class extends SpyCompute { provision() { return new Promise(() => {}); } })();
  const { result } = await apply(h, async () => demand(2));
  assert.deepEqual(await stateRunners(h), []);
  assert.match(result.failed[0].error, /provision runner-0-0 timed out/);
  const st = await h.state();
  assert.equal(opFor(st, 'runner-0-0').status, 'unknown');
  assert.equal(describeState(st, h.config, h.clock).unconfirmedOps.length, 2);
});

test('a busy runner is never destroyed, even from a hand-made plan', async () => {
  const h = harness();
  const d = demand(0, [runner('b1', 'busy', 0)]);
  const plan = { basis: 0, fleet: 1, desired: 0, reasons: [], actions: [{ type: 'destroy', id: 'b1', key: '0:destroy:0' }] };
  const r = await executePlan({ ...h, plan, demand: d, now: h.now });
  assert.equal(h.compute.count('destroy'), 0);
  assert.match(r.failed[0].error, /refused: runner b1 is busy/);
});

test('an unknown action type is an error naming the key', async () => {
  const h = harness();
  const plan = { basis: 0, fleet: 0, desired: 0, reasons: [], actions: [{ type: 'explode', key: '0:explode:0' }] };
  await assert.rejects(executePlan({ ...h, plan, now: h.now }), /unknown action type explode \(key 0:explode:0\)/);
});

test('drain, then destroy once the runner has no job', async () => {
  const h = harness({ idleSeconds: 100, scaleDownCooldownSeconds: 0 });
  await apply(h, async () => demand(2));
  const ids = await stateRunners(h);
  const idle = (n) => async () => demand(0, ids.map((id) => runner(id, 'idle', n)));
  const hooked = [];
  const r = await apply(h, idle(500), { drainRunner: async (id) => { hooked.push(id); } });
  assert.deepEqual(r.plan.actions.map((a) => a.type), ['drain', 'drain']);
  assert.deepEqual(hooked.sort(), ids);
  assert.equal(h.compute.count('destroy'), 0, 'drain does not destroy');
  assert.ok((await h.state()).runners[ids[0]].draining);
  const busyDraining = await apply(h, async () => demand(0, ids.map((id) => runner(id, 'busy', 0))));
  assert.deepEqual(busyDraining.plan.actions, []);
  const done = await apply(h, async () => demand(0, ids.map((id) => runner(id, 'draining', 20))));
  assert.deepEqual(done.plan.actions.map((a) => a.type), ['destroy', 'destroy']);
  assert.deepEqual(await stateRunners(h), []);
  assert.equal(h.compute.count('destroy'), 2);
});

test('a failing drain hook rolls the intent back and reports the failure', async () => {
  const h = harness();
  await apply(h, async () => demand(1));
  const [id] = await stateRunners(h);
  const r = await drainOne({ ...h, id, execute: true, drainRunner: async () => { throw new Error('hook down'); }, now: h.now });
  assert.match(r.failed[0].error, /hook down/);
  assert.equal((await h.state()).runners[id].draining, false);
});

test('manual drain: unknown id, dry run, execute, repeat', async () => {
  const h = harness();
  await apply(h, async () => demand(1));
  const [id] = await stateRunners(h);
  await assert.rejects(drainOne({ ...h, id: 'nope', now: h.now }), /cannot drain nope: not a runner/);
  const dry = await drainOne({ ...h, id, now: h.now });
  assert.equal(dry.noop, true);
  assert.equal((await h.state()).runners[id].draining, false);
  const hooked = [];
  const real = await drainOne({ ...h, id, execute: true, drainRunner: async (x) => { hooked.push(x); }, now: h.now });
  assert.deepEqual([real.failed, hooked], [[], [id]]);
  assert.equal((await h.state()).runners[id].draining, true);
  assert.equal((await h.state()).lastScaleDownAt, null, 'a manual drain does not start the scale-down cooldown');
  const again = await drainOne({ ...h, id, execute: true, now: h.now });
  assert.equal(again.noop, true);
  assert.ok(h.events().includes('runner-pool.drain.noop'));
});

test('an unlisted runner can be drained when the demand lists it', async () => {
  const h = harness();
  const d = demand(0, [runner('external-1', 'idle', 5)]);
  const r = await drainOne({ ...h, id: 'external-1', demand: d, execute: true, now: h.now });
  assert.deepEqual(r.failed, []);
  assert.equal((await h.state()).runners['external-1'].draining, true);
});

test('crash loop: replacements stop at the hourly cap and resume after the hour', async () => {
  const h = harness({ maxReplacementsPerHour: 2, minRunners: 1 });
  const allUnhealthy = async () => demand(0, (await stateRunners(h)).map((id) => runner(id, 'unhealthy')));
  await apply(h, async () => demand(0));
  assert.equal(h.compute.count('provision'), 1);
  for (let i = 0; i < 5; i++) { h.clock += 1000; await apply(h, allUnhealthy); }
  assert.equal(h.compute.count('provision'), 3, 'one initial runner and two replacements');
  assert.equal(h.compute.count('destroy'), 2);
  assert.equal(describeState(await h.state(), h.config, h.clock).replacementsLastHour, 2);
  assert.ok(h.lines.some((l) => l.event === 'runner-pool.plan.reason' && l.code === 'replacement-cap'));
  h.clock += 3_600_000;
  await apply(h, allUnhealthy);
  assert.equal(h.compute.count('provision'), 4);
});

test('a replace whose destroy fails does not provision a new runner', async () => {
  const h = harness();
  await apply(h, async () => demand(1));
  const [id] = await stateRunners(h);
  h.compute = new (class extends SpyCompute { async destroy() { throw new Error('cannot destroy'); } })();
  const { result } = await apply(h, async () => demand(0, [runner(id, 'unhealthy')]));
  assert.equal(result.failed.length, 2);
  assert.match(result.failed[1].error, /not attempted/);
  assert.equal(h.compute.count('provision'), 0);
  assert.deepEqual(await stateRunners(h), [id]);
});

test('spend cap: growth dropped, notified once per UTC day, again the next day', async () => {
  const h = harness({ maxSpendPerDay: 5 });
  const getDemand = async () => demand(4);
  for (let i = 0; i < 3; i++) await apply(h, getDemand);
  assert.equal(h.compute.count('provision'), 0);
  assert.equal(h.notifier.sent.length, 1);
  assert.match(h.notifier.sent[0].text, /maxSpendPerDay 5/);
  assert.equal(h.notifier.sent[0].channel, h.config.notifyChannel);
  assert.equal(h.lines.filter((l) => l.event === 'runner-pool.spend-cap' && l.level === 'warn').length, 1);
  h.clock += 86_400_000;
  await apply(h, getDemand);
  assert.equal(h.notifier.sent.length, 2);
});

test('spend cap without a notifier still logs, and a failing notifier does not stop the run', async () => {
  const h = harness({ maxSpendPerDay: 5 });
  await apply({ ...h, notifier: undefined }, async () => demand(4));
  assert.ok(h.events().includes('runner-pool.spend-cap'));
  const h2 = harness({ maxSpendPerDay: 5 });
  h2.notifier = { notify: async () => { throw new Error('chat down'); } };
  await apply(h2, async () => demand(4));
  assert.ok(h2.lines.some((l) => l.event === 'runner-pool.notify.fail' && /chat down/.test(l.message)));
});

test('spend accrues per runner-hour and resets on a new UTC day', async () => {
  const h = harness();
  await apply(h, async () => demand(2));
  h.clock += 3_600_000;
  assert.equal(describeState(await h.state(), h.config, h.clock).spendToday, 2);
  h.clock += 86_400_000;
  assert.equal(describeState(await h.state(), h.config, h.clock).spendToday, 26, '13 hours of two runners on the new day');
});

test('kill switch: no actions while the stop file exists, for apply and drain', async () => {
  const h = harness({}, tmp.dir);
  const stop = h.config.stopFile;
  writeFileSync(stop, 'stop');
  const r = await apply(h, async () => demand(4));
  assert.equal(r.stopped, 'stop-file');
  assert.equal(h.compute.calls.length, 0);
  assert.equal(await h.statusStore.get(h.config.stateKey), null);
  const d = await drainOne({ ...h, id: 'x', execute: true, now: h.now });
  assert.equal(d.stopped, 'stop-file');
  assert.equal(describeState(await h.state(), h.config, h.clock).stopFile, true);
  const { rmSync } = await import('node:fs');
  rmSync(stop);
  assert.equal((await apply(h, async () => demand(4))).stopped, null);
  assert.equal(h.compute.count('provision'), 2);
});

test('bad demand fails before anything happens, naming the field', async () => {
  const h = harness();
  await assert.rejects(runApply({ ...h, getDemand: async () => ({ queued: -1, running: 0, idle: 0, runners: [] }), execute: true, now: h.now }), /demand: queued must be an integer >= 0/);
  assert.equal(h.compute.calls.length, 0);
});

test('state is the same shape after a store round trip', async () => {
  const h = harness();
  await apply(h, async () => demand(2));
  const { state, version } = await loadState(h.statusStore, h.config.stateKey);
  assert.ok(version >= 3);
  assert.deepEqual(Object.keys(state).sort(), ['lastScaleDownAt', 'lastScaleUpAt', 'ops', 'opSeq', 'replacements', 'runners', 'spend'].sort());
});

test('old operation records are pruned', () => {
  const ops = {};
  for (let i = 0; i < 250; i++) ops[`k${i}`] = { status: 'done' };
  pruneOps(ops);
  assert.equal(Object.keys(ops).length, 200);
  assert.ok(!('k49' in ops) && 'k50' in ops);
});

test('MemoryCompute end to end: grow, shrink, empty', async () => {
  const h = harness({ idleSeconds: 60, scaleDownCooldownSeconds: 0, scaleUpCooldownSeconds: 0, jobsPerRunner: 3 });
  h.compute = new MemoryCompute();
  const view = async (queued, st, idle) => demand(queued, (await stateRunners(h)).map((id) => runner(id, st, idle)));
  await apply(h, async () => demand(6));
  await apply(h, async () => demand(6));
  assert.equal((await stateRunners(h)).length, 2, 'pending runners absorb the queue until they register');
  await apply(h, async () => view(0, 'idle', 120));
  await apply(h, async () => view(0, 'draining', 5));
  assert.deepEqual(await stateRunners(h), []);
  assert.equal(describeState(await h.state(), h.config, h.clock).unconfirmedOps.length, 0);
  const missing = h.compute;
  await assert.rejects(missing.health('runner-0-0'), (e) => e.kind === 'not-found');
});
