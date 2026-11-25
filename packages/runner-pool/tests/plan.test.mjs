import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPool } from '../src/plan.mjs';
import { resolveConfig } from '../src/config.mjs';
import { emptyState } from '../src/state.mjs';
import { NOW, iso, runner, demand } from './helpers.mjs';

const cfg = (o = {}) => resolveConfig({ maxRunners: 6, maxStepUp: 2, ...o });
const types = (p) => p.actions.map((a) => a.type);
const codes = (p) => p.reasons.map((r) => r.code);
const provisioned = (p) => p.actions.filter((a) => a.type === 'provision').reduce((n, a) => n + a.n, 0);
const stateWith = (o) => ({ ...emptyState(), ...o });

test('scale-up table: queue size, threshold, jobsPerRunner, step limit', () => {
  const rows = [
    // [config, queued, expected new runners]
    [{ scaleUpQueueThreshold: 1 }, 1, 0],
    [{ scaleUpQueueThreshold: 1 }, 2, 2],
    [{}, 0, 0],
    [{ jobsPerRunner: 4, maxStepUp: 5 }, 10, 3],
    [{ jobsPerRunner: 4, maxStepUp: 2 }, 10, 2],
    [{ jobsPerRunner: 4, maxStepUp: 5 }, 4, 1],
    [{ jobsPerRunner: 4, maxStepUp: 5 }, 5, 2],
    [{ maxStepUp: 1 }, 50, 1],
  ];
  for (const [c, queued, want] of rows) {
    assert.equal(provisioned(planPool(demand(queued), emptyState(), cfg(c), NOW)), want, JSON.stringify([c, queued]));
  }
});

test('idle and pending runners absorb the queue', () => {
  const idle = demand(2, [runner('a', 'idle', 10), runner('b', 'idle', 10)]);
  assert.deepEqual(planPool(idle, emptyState(), cfg(), NOW).actions, []);
  const pendingState = stateWith({ runners: { a: { id: 'a', createdAt: iso(NOW - 10_000), draining: false } } });
  assert.equal(provisioned(planPool(demand(2), pendingState, cfg(), NOW)), 1);
});

test('maxRunners always wins, and says so', () => {
  const busy = [runner('a', 'busy'), runner('b', 'busy'), runner('c', 'busy')];
  const p = planPool(demand(10, busy), emptyState(), cfg({ maxRunners: 3 }), NOW);
  assert.deepEqual(p.actions, []);
  assert.ok(codes(p).includes('max-runners'));
  const room = planPool(demand(10, busy), emptyState(), cfg({ maxRunners: 4, maxStepUp: 5 }), NOW);
  assert.equal(provisioned(room), 1);
  assert.equal(room.desired, 4);
});

test('minRunners is filled even with an empty queue, ignoring cooldown', () => {
  const recent = stateWith({ lastScaleUpAt: iso(NOW - 1000) });
  const p = planPool(demand(0), recent, cfg({ minRunners: 2 }), NOW);
  assert.equal(provisioned(p), 2);
  assert.equal(p.desired, 2);
});

test('scale-up cooldown blocks queue growth until it has passed', () => {
  const st = stateWith({ lastScaleUpAt: iso(NOW - 30_000) });
  const blocked = planPool(demand(4), st, cfg({ scaleUpCooldownSeconds: 60 }), NOW);
  assert.deepEqual(blocked.actions, []);
  assert.deepEqual(codes(blocked), ['scale-up-cooldown']);
  assert.equal(provisioned(planPool(demand(4), st, cfg({ scaleUpCooldownSeconds: 60 }), NOW + 31_000)), 2);
});

test('scale-down table: idle threshold, minimum, order', () => {
  const rs = [runner('a', 'idle', 301), runner('b', 'idle', 900), runner('c', 'idle', 300), runner('d', 'idle', 10)];
  const drained = (p) => p.actions.filter((a) => a.type === 'drain').map((a) => a.id);
  assert.deepEqual(drained(planPool(demand(0, rs), emptyState(), cfg({ idleSeconds: 300 }), NOW)), ['b', 'a']);
  assert.deepEqual(drained(planPool(demand(0, rs), emptyState(), cfg({ idleSeconds: 300, minRunners: 3 }), NOW)), ['b']);
  assert.deepEqual(drained(planPool(demand(0, rs), emptyState(), cfg({ idleSeconds: 300, minRunners: 4 }), NOW)), []);
  assert.deepEqual(drained(planPool(demand(0, rs), emptyState(), cfg({ idleSeconds: 1000 }), NOW)), []);
});

test('no scale-down while work is queued, and not inside the scale-down cooldown', () => {
  const rs = [runner('a', 'idle', 900)];
  assert.deepEqual(planPool(demand(1, rs), emptyState(), cfg({ scaleUpQueueThreshold: 5 }), NOW).actions, []);
  const st = stateWith({ lastScaleDownAt: iso(NOW - 10_000) });
  const p = planPool(demand(0, rs), st, cfg({ scaleDownCooldownSeconds: 60 }), NOW);
  assert.deepEqual(p.actions, []);
  assert.deepEqual(codes(p), ['scale-down-cooldown']);
  assert.deepEqual(types(planPool(demand(0, rs), st, cfg({ scaleDownCooldownSeconds: 60 }), NOW + 60_000)), ['drain']);
});

test('a busy runner is never drained or destroyed, even when marked draining', () => {
  const rs = [runner('a', 'busy', 99_999)];
  assert.deepEqual(planPool(demand(0, rs), emptyState(), cfg(), NOW).actions, []);
  const draining = stateWith({ runners: { a: { id: 'a', createdAt: iso(NOW - 5000), draining: true } } });
  assert.deepEqual(planPool(demand(0, rs), draining, cfg(), NOW).actions, []);
  const reported = [runner('a', 'draining', 0)];
  assert.deepEqual(planPool(demand(0, reported), emptyState(), cfg(), NOW).actions, []);
});

test('a draining runner with no job is destroyed; a recorded drain wins over an idle report', () => {
  assert.deepEqual(types(planPool(demand(0, [runner('a', 'draining', 5)]), emptyState(), cfg(), NOW)), ['destroy']);
  const draining = stateWith({ runners: { a: { id: 'a', createdAt: iso(NOW - 5000), draining: true } } });
  assert.deepEqual(types(planPool(demand(0, [runner('a', 'idle', 5)]), draining, cfg(), NOW)), ['destroy']);
});

test('state-only runners: pending, then unhealthy after the registration timeout; draining ones are destroyed', () => {
  const young = stateWith({ runners: { a: { id: 'a', createdAt: iso(NOW - 10_000), draining: false } } });
  const p = planPool(demand(0), young, cfg({ minRunners: 1 }), NOW);
  assert.deepEqual(p.actions, []);
  assert.equal(p.fleet, 1);
  const old = stateWith({ runners: { a: { id: 'a', createdAt: iso(NOW - 700_000), draining: false } } });
  assert.deepEqual(types(planPool(demand(0), old, cfg({ registrationTimeoutSeconds: 600 }), NOW)), ['replace']);
  const gone = stateWith({ runners: { a: { id: 'a', createdAt: iso(NOW - 1000), draining: true } } });
  assert.deepEqual(types(planPool(demand(0), gone, cfg(), NOW)), ['destroy']);
});

test('unhealthy runners are replaced, bounded per hour', () => {
  const rs = [runner('a', 'unhealthy'), runner('b', 'unhealthy'), runner('c', 'unhealthy')];
  const p = planPool(demand(0, rs), emptyState(), cfg({ maxReplacementsPerHour: 2 }), NOW);
  assert.deepEqual(p.actions.filter((a) => a.type === 'replace').map((a) => a.id), ['a', 'b']);
  assert.deepEqual(codes(p), ['replacement-cap']);
  const used = stateWith({ replacements: [iso(NOW - 600_000), iso(NOW - 700_000)] });
  assert.deepEqual(planPool(demand(0, rs), used, cfg({ maxReplacementsPerHour: 2 }), NOW).actions, []);
  const aged = stateWith({ replacements: [iso(NOW - 3_700_000), iso(NOW - 3_800_000)] });
  assert.equal(planPool(demand(0, rs), aged, cfg({ maxReplacementsPerHour: 2 }), NOW).actions.length, 2);
  assert.deepEqual(planPool(demand(0, rs), emptyState(), cfg({ maxReplacementsPerHour: 0 }), NOW).actions, []);
});

test('spend cap drops growth and says spend-cap; replacements are not blocked', () => {
  // 12 hours left in the day at the fixed clock: each runner projects to 12 units.
  const tight = cfg({ costPerRunnerHour: 1, maxSpendPerDay: 30, maxStepUp: 4 });
  const p = planPool(demand(8), emptyState(), tight, NOW);
  assert.equal(provisioned(p), 2);
  assert.deepEqual(codes(p), ['spend-cap']);
  assert.deepEqual(planPool(demand(8), emptyState(), cfg({ maxSpendPerDay: 5 }), NOW).actions, []);
  const rs = [runner('a', 'unhealthy')];
  assert.deepEqual(types(planPool(demand(0, rs), emptyState(), cfg({ maxSpendPerDay: 1 }), NOW)), ['replace']);
});

test('spend already accrued today counts against the cap', () => {
  const spent = stateWith({ spend: { day: '2030-01-01', units: 100, at: iso(NOW), runners: 0, notifiedDay: null } });
  const p = planPool(demand(2), spent, cfg({ maxSpendPerDay: 105 }), NOW);
  assert.deepEqual(p.actions, []);
  assert.deepEqual(codes(p), ['spend-cap']);
  const yesterday = stateWith({ spend: { day: '2029-12-31', units: 100, at: iso(NOW - 86_400_000), runners: 0, notifiedDay: null } });
  assert.equal(provisioned(planPool(demand(2), yesterday, cfg({ maxSpendPerDay: 105 }), NOW)), 2);
});

test('planning twice from the same inputs gives the same plan and does not touch the inputs', () => {
  const d = demand(5, [runner('a', 'busy'), runner('b', 'unhealthy'), runner('c', 'draining', 3)]);
  const st = stateWith({ opSeq: 4, lastScaleUpAt: iso(NOW - 999_000) });
  const before = structuredClone([d, st]);
  const c = cfg();
  assert.deepEqual(planPool(d, st, c, NOW), planPool(d, st, c, new Date(NOW)));
  assert.deepEqual([d, st], before);
  assert.ok(planPool(d, st, c, NOW).actions.every((a) => a.key.startsWith('4:')));
});

test('limits hold over many pseudo-random situations', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const c = cfg({ minRunners: 1, maxRunners: 4, maxStepUp: 3, maxSpendPerDay: 1000, idleSeconds: 100 });
  for (let i = 0; i < 400; i++) {
    const rs = Array.from({ length: rnd(5) }, (_, k) => runner(`r${k}`, ['idle', 'busy', 'draining', 'unhealthy'][rnd(4)], rnd(600)));
    const p = planPool(demand(rnd(30), rs), emptyState(), c, NOW);
    const destroyed = p.actions.filter((a) => a.type === 'destroy').length;
    const after = rs.length - destroyed + provisioned(p);
    assert.ok(after <= Math.max(4, rs.length), `fleet after ${after} exceeds max, case ${i}`);
    const activeBefore = rs.filter((r) => r.state === 'idle' || r.state === 'busy').length;
    const drained = p.actions.filter((a) => a.type === 'drain').length;
    if (drained) assert.ok(activeBefore - drained >= 1, `drained below min, case ${i}`);
    for (const a of p.actions) if (a.type === 'destroy' || a.type === 'drain') assert.notEqual(rs.find((r) => r.id === a.id).state, 'busy');
  }
});
