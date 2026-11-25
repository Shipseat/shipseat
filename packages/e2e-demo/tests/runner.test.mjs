import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAll, runScene, summarize } from '../src/runner.mjs';
import { capture, fakeDriver, makeConfig, ok, scene, sleep, step, tempDir } from './helpers.mjs';

const run = (s, driver, config = makeConfig(), extra = {}) => {
  const { log, lines } = capture();
  return runScene(s, { driver, config, log, runId: 'run-1', ...extra }).then((r) => ({ r, lines }));
};

test('a passing scene reports passed with step records', async () => {
  const { r, lines } = await run(scene('s1', [step('a', {}, [ok()])]), fakeDriver(() => ({ status: 200 })));
  assert.equal(r.status, 'passed');
  assert.equal(r.attempts, 1);
  assert.deepEqual(r.steps.map((s) => [s.id, s.status]), [['a', 'passed']]);
  assert.deepEqual(lines.map((l) => l.event), ['e2e-demo.scene.pass']);
});

test('a failed assertion names scene, step, path, expected and actual', async () => {
  const { r, lines } = await run(scene('s1', [step('a', {}, [ok('status', 201), ok('body.id', 'x')])]), fakeDriver(() => ({ status: 200, body: { id: 'y' } })));
  assert.equal(r.status, 'failed');
  assert.equal(r.steps[0].failures.length, 2);
  assert.deepEqual(r.steps[0].failures[0], { path: 'status', op: 'equals', expected: 201, actual: 200 });
  assert.equal(r.error, 'step a: status equals 201, actual 200; body.id equals "x", actual "y"');
  assert.equal(lines[0].event, 'e2e-demo.scene.fail');
  assert.equal(lines[0].sceneId, 's1');
});

test('save then reuse: a saved value is interpolated into a later step, runId is built in', async () => {
  const seen = [];
  const driver = fakeDriver((args) => { seen.push(args); return args.path === '/create' ? { status: 201, body: { id: 77 } } : { status: 200, body: { echoed: args.path, tag: args.tag } }; });
  const s = scene('s1', [
    step('create', { path: '/create' }, [ok('status', 201)], { save: { orderId: 'body.id' } }),
    step('read', { path: '/orders/{{orderId}}', tag: 'run-{{runId}}' }, [ok('body.echoed', '/orders/77'), ok('body.tag', 'run-run-1')]),
  ]);
  const { r } = await run(s, driver);
  assert.equal(r.status, 'passed');
  assert.equal(seen[1].path, '/orders/77');
});

test('an unresolved reference fails the step with its name and skips the rest', async () => {
  const { r } = await run(scene('s1', [step('a', { path: '/x/{{ghost}}' }, [ok()]), step('b', {}, [ok()])]), fakeDriver(() => ({ status: 200 })));
  assert.equal(r.status, 'failed');
  assert.match(r.error, /step a: unresolved reference \{\{ghost\}\}/);
  assert.equal(r.steps[1].status, 'skipped');
});

test('save fails when the path is not in the result', async () => {
  const { r } = await run(scene('s1', [step('a', {}, [ok()], { save: { id: 'body.id' } })]), fakeDriver(() => ({ status: 200 })));
  assert.match(r.error, /save id: path body\.id not found in result/);
});

test('a throwing driver call fails the step with the driver message', async () => {
  const { r } = await run(scene('s1', [step('a', {}, [ok()])]), fakeDriver(() => { throw new Error('connection refused'); }));
  assert.equal(r.error, 'step a: connection refused');
});

test('step timeout: the step fails and the signal is aborted', async () => {
  let signal;
  const driver = fakeDriver(async (_a, ctx) => { signal = ctx.signal; await sleep(300); return { status: 200 }; });
  const t0 = Date.now();
  const { r } = await run(scene('s1', [step('slow', {}, [ok()], { timeoutMs: 30 })]), driver);
  assert.match(r.error, /step slow: timed out after 30 ms/);
  assert.ok(Date.now() - t0 < 250);
  assert.equal(signal.aborted, true);
});

test('config timeoutMs is the default step limit', async () => {
  const { r } = await run(scene('s1', [step('slow', {}, [ok()])]), fakeDriver(async () => { await sleep(200); return { status: 200 }; }), makeConfig({ timeoutMs: 25 }));
  assert.match(r.error, /timed out after 25 ms/);
});

test('scene timeout stops the scene between slow steps', async () => {
  const driver = fakeDriver(async () => { await sleep(60); return { status: 200 }; });
  const s = scene('s1', [step('a', {}, [ok()]), step('b', {}, [ok()]), step('c', {}, [ok()])], { timeoutMs: 100 });
  const { r } = await run(s, driver);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /scene s1 timed out after 100 ms/);
  assert.ok(r.steps.some((x) => x.status === 'skipped'));
});

test('retry: passing only on a later attempt is flaky, with the first failure kept', async () => {
  let calls = 0;
  const driver = fakeDriver(() => { calls += 1; return { status: calls === 1 ? 500 : 200 }; });
  const { r, lines } = await run(scene('s1', [step('a', {}, [ok()])]), driver, makeConfig({ retries: 1 }));
  assert.equal(r.status, 'flaky');
  assert.equal(r.attempts, 2);
  assert.match(r.firstFailure, /status equals 200, actual 500/);
  assert.equal(lines[0].level, 'warn');
  assert.equal(lines[0].event, 'e2e-demo.scene.flaky');
});

test('retry: with retries 0 the same scene fails, and a scene retries setting overrides the config', async () => {
  const flakyDriver = () => { let n = 0; return fakeDriver(() => { n += 1; return { status: n === 1 ? 500 : 200 }; }); };
  assert.equal((await run(scene('s1', [step('a', {}, [ok()])]), flakyDriver())).r.status, 'failed');
  assert.equal((await run(scene('s1', [step('a', {}, [ok()])], { retries: 2 }), flakyDriver())).r.status, 'flaky');
});

test('retry: a scene that always fails reports failed with all attempts', async () => {
  const { r } = await run(scene('s1', [step('a', {}, [ok()])]), fakeDriver(() => ({ status: 500 })), makeConfig({ retries: 2 }));
  assert.equal(r.status, 'failed');
  assert.equal(r.attempts, 3);
});

test('each attempt gets a fresh context', async () => {
  const contexts = [];
  const driver = fakeDriver((_a, ctx) => { contexts.push(ctx); ctx.vars.leak = true; return { status: contexts.length === 1 ? 500 : 200 }; });
  await run(scene('s1', [step('a', {}, [ok()])]), driver, makeConfig({ retries: 1 }));
  assert.notEqual(contexts[0], contexts[1]);
  assert.equal(contexts[1].vars.leak, true);
  assert.notEqual(contexts[0].vars, contexts[1].vars);
});

test('cleanup runs after a failed step and uses what was saved', async () => {
  const calls = [];
  const driver = fakeDriver((args) => { calls.push(args.path); return { status: args.path === '/boom' ? 500 : 200, body: { id: 5 } }; });
  const s = scene('s1', [step('make', { path: '/make' }, [ok()], { save: { id: 'body.id' } }), step('boom', { path: '/boom' }, [ok()])], { cleanup: [step('drop', { path: '/drop/{{id}}' }, [ok()])] });
  const { r } = await run(s, driver);
  assert.equal(r.status, 'failed');
  assert.deepEqual(calls, ['/make', '/boom', '/drop/5']);
  assert.equal(r.cleanup[0].status, 'passed');
});

test('cleanup runs when a step times out and when the scene times out', async () => {
  const calls = [];
  const driver = fakeDriver(async (args) => { calls.push(args.path); if (args.path === '/slow') await sleep(300); return { status: 200 }; });
  const s = scene('s1', [step('slow', { path: '/slow' }, [ok()])], { timeoutMs: 40, cleanup: [step('drop', { path: '/drop' }, [])] });
  const { r } = await run(s, driver);
  assert.equal(r.status, 'failed');
  assert.deepEqual(calls, ['/slow', '/drop']);
});

test('a cleanup step whose reference was never saved is skipped, not failed', async () => {
  const s = scene('s1', [step('make', {}, [ok()])], { cleanup: [step('drop', { path: '/drop/{{id}}' }, [])] });
  const { r } = await run(s, fakeDriver(() => ({ status: 500 })));
  assert.equal(r.status, 'failed');
  assert.match(r.error, /status equals 200/);
  assert.equal(r.cleanup[0].status, 'skipped');
});

test('a failing cleanup step fails an otherwise passing scene', async () => {
  const s = scene('s1', [step('a', { path: '/a' }, [ok()])], { cleanup: [step('drop', { path: '/drop' }, [ok('status', 204)])] });
  const { r } = await run(s, fakeDriver((args) => ({ status: args.path === '/a' ? 200 : 500 })));
  assert.equal(r.status, 'failed');
  assert.match(r.error, /^cleanup step drop: status equals 204, actual 500/);
});

test('teardown runs even after a failure, and its error is reported', async () => {
  let torn = 0;
  const driver = fakeDriver(() => ({ status: 500 }), { teardown: () => { torn += 1; } });
  await run(scene('s1', [step('a', {}, [ok()])]), driver);
  assert.equal(torn, 1);
  const bad = fakeDriver(() => ({ status: 200 }), { teardown: () => { throw new Error('close failed'); } });
  assert.match((await run(scene('s1', [step('a', {}, [ok()])]), bad)).r.error, /teardown failed: close failed/);
});

test('a driver setup failure fails the scene, skips its steps and does not run cleanup', async () => {
  let called = 0;
  const driver = fakeDriver(() => { called += 1; return { status: 200 }; }, { setup: () => { throw new Error('token missing'); } });
  const { r } = await run(scene('s1', [step('a', {}, [ok()])], { cleanup: [step('c', {}, [])] }), driver);
  assert.match(r.error, /scene s1: setup failed: token missing/);
  assert.equal(r.steps[0].status, 'skipped');
  assert.equal(called, 0);
  assert.deepEqual(r.cleanup, []);
});

test('secrets never appear in failure output, results or log lines', async () => {
  const secret = 'tok-LiveValue12345';
  const driver = fakeDriver(() => ({ status: 200, body: { echoed: `you sent ${secret}`, password: 'hunter2-long', mail: 'jane' + '@' + 'example.com' } }), { setup: (ctx) => { ctx.secrets.push(secret); } });
  const s = scene('s1', [step('a', {}, [{ path: 'body.echoed', op: 'equals', value: 'nothing' }, { path: 'body.password', op: 'equals', value: 'x' }, { path: 'body.mail', op: 'equals', value: 'x' }])]);
  const { r, lines } = await run(s, driver);
  const everything = JSON.stringify({ r, lines });
  assert.equal(r.status, 'failed');
  for (const leak of [secret, 'hunter2-long', 'jane' + '@' + 'example.com']) assert.equal(everything.includes(leak), false, `leaked ${leak}`);
  assert.match(r.error, /you sent \[redacted\]/);
});

test('a scene module supplies custom actions, used before the driver', async () => {
  const config = makeConfig({}, tempDir());
  mkdirSync(config.scenesDir, { recursive: true });
  writeFileSync(join(config.scenesDir, 'custom.mjs'), 'export const actions = { double: (args) => ({ status: 200, body: { value: args.n * 2 } }) };\n');
  let driverCalls = 0;
  const s = { id: 's1', title: 't', module: 'custom.mjs', steps: [{ id: 'a', action: { name: 'double', args: { n: 4 } }, expect: [ok('body.value', 8)] }] };
  const { r } = await run(s, fakeDriver(() => { driverCalls += 1; return { status: 200 }; }), config);
  assert.equal(r.status, 'passed');
  assert.equal(driverCalls, 0);
});

test('a missing or broken scene module fails the scene naming the file', async () => {
  const config = makeConfig({}, tempDir());
  mkdirSync(config.scenesDir, { recursive: true });
  writeFileSync(join(config.scenesDir, 'bad.mjs'), 'export const actions = { nope: 3 };\n');
  const s = (module) => ({ id: 's1', title: 't', module, steps: [{ id: 'a', action: { name: 'x' }, expect: [ok()] }] });
  assert.match((await run(s('missing.mjs'), fakeDriver(() => ({ status: 200 })), config)).r.error, /cannot load module .*missing\.mjs/);
  assert.match((await run(s('bad.mjs'), fakeDriver(() => ({ status: 200 })), config)).r.error, /bad\.mjs: actions\.nope is not a function/);
});

const trio = () => [scene('s1', [step('a', { fail: true }, [ok()])]), scene('s2', [step('a', {}, [ok()])]), scene('s3', [step('a', {}, [ok()])])];
const failFirst = () => fakeDriver((args) => ({ status: args.fail ? 500 : 200 }));

test('without bail every scene runs', async () => {
  const { log } = capture();
  const results = await runAll(trio(), { driver: failFirst(), config: makeConfig(), log, runId: 'r' });
  assert.deepEqual(results.map((r) => r.status), ['failed', 'passed', 'passed']);
});

test('bail: scenes after the first failure are skipped', async () => {
  const { log } = capture();
  const results = await runAll(trio(), { driver: failFirst(), config: makeConfig(), log, runId: 'r', bail: true });
  assert.deepEqual(results.map((r) => r.status), ['failed', 'skipped', 'skipped']);
  assert.deepEqual(summarize(results, 5), { total: 3, passed: 0, failed: 1, flaky: 0, skipped: 2, durationMs: 5 });
});

test('parallel: scenes overlap but results keep scene order', async () => {
  const { log } = capture();
  let running = 0;
  let peak = 0;
  const delays = { p1: 80, p2: 10, p3: 40, p4: 5 };
  const driver = fakeDriver(async (args) => { running += 1; peak = Math.max(peak, running); await sleep(delays[args.id]); running -= 1; return { status: 200 }; });
  const scenes = Object.keys(delays).map((id) => scene(id, [step('a', { id }, [ok()])]));
  const results = await runAll(scenes, { driver, config: makeConfig(), log, runId: 'r', parallel: 3 });
  assert.deepEqual(results.map((r) => r.id), ['p1', 'p2', 'p3', 'p4']);
  assert.ok(peak >= 2 && peak <= 3, `peak ${peak}`);
  const serial = await runAll(scenes, { driver, config: makeConfig(), log, runId: 'r', parallel: 1 });
  assert.deepEqual(serial.map((r) => r.id), ['p1', 'p2', 'p3', 'p4']);
});

test('summarize counts every status', () => {
  const s = summarize([{ status: 'passed' }, { status: 'passed' }, { status: 'flaky' }, { status: 'failed' }, { status: 'skipped' }], 9);
  assert.deepEqual(s, { total: 5, passed: 2, failed: 1, flaky: 1, skipped: 1, durationMs: 9 });
});
