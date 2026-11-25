import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../src/cli.mjs';
import { loadConfig } from '../src/config.mjs';
import { runSuite } from '../src/runner.mjs';
import { startShop } from '../examples/shop/server.mjs';
import { capture, fakeDriver, ok, scene, step, tempDir, tempProject } from './helpers.mjs';

const TOKEN = 'test-token-0123456789';
let shop;

before(async () => { shop = await startShop({ token: TOKEN }); });
after(() => shop.close());

const env = { SHOP_TOKEN: TOKEN };
const exec = async (command, project, args = [], overrides = env) => {
  const { log, lines } = capture();
  const code = await runCommand(command, ['--config', project.configFile, ...args], log, overrides);
  return { code, lines, text: lines.map((l) => `${l.event} ${l.message}`).join('\n') };
};
const results = (project) => JSON.parse(readFileSync(join(project.dir, 'out', 'results.json'), 'utf8'));

test('init writes the starter files, and a rerun changes nothing and says so', async () => {
  const dir = tempDir();
  const first = capture();
  assert.equal(await runCommand('init', ['--dir', dir], first.log), 0);
  const files = ['e2e-demo.config.json', 'scenes/list-products.scene.json', 'coverage.json'].map((f) => join(dir, f));
  for (const f of files) assert.ok(existsSync(f), f);
  assert.equal(first.lines.filter((l) => l.event === 'e2e-demo.init.created').length, 3);
  assert.doesNotThrow(() => loadConfig(join(dir, 'e2e-demo.config.json')));

  writeFileSync(files[0], '{"baseUrl":"http://127.0.0.1:9","allowedHosts":["127.0.0.1"]}');
  const second = capture();
  assert.equal(await runCommand('init', ['--dir', dir], second.log), 0);
  assert.equal(readFileSync(files[0], 'utf8'), '{"baseUrl":"http://127.0.0.1:9","allowedHosts":["127.0.0.1"]}');
  assert.equal(second.lines.filter((l) => l.event === 'e2e-demo.init.kept').length, 3);
  assert.ok(second.lines.some((l) => l.event === 'e2e-demo.init.unchanged' && /nothing to do/.test(l.message)));
});

test('init --dry-run writes nothing', async () => {
  const dir = tempDir();
  const { log, lines } = capture();
  assert.equal(await runCommand('init', ['--dir', dir, '--dry-run'], log), 0);
  assert.equal(existsSync(join(dir, 'coverage.json')), false);
  assert.equal(lines.filter((l) => l.event === 'e2e-demo.init.plan').length, 3);
});

test('the starter files validate and the starter scene runs against the example shop', async () => {
  const dir = tempDir();
  const quiet = capture();
  await runCommand('init', ['--dir', dir], quiet.log);
  const project = { dir, configFile: join(dir, 'e2e-demo.config.json') };
  writeFileSync(project.configFile, JSON.stringify({ baseUrl: shop.url, allowedHosts: ['127.0.0.1'], tokenEnv: 'SHOP_TOKEN', resultsFile: 'out/results.json' }));
  assert.equal((await exec('validate', project)).code, 0);
  assert.equal((await exec('run', project)).code, 0);
});

test('list prints every scene with its id and title', async () => {
  const project = tempProject({ baseUrl: shop.url });
  const { code, lines } = await exec('list', project);
  assert.equal(code, 0);
  assert.deepEqual(lines.filter((l) => l.event === 'e2e-demo.scene').map((l) => l.message.split(':')[0]), ['auth-failure', 'create-order', 'list-products', 'missing-order', 'order-validation-error']);
});

test('validate passes on the example and reports every problem otherwise', async () => {
  const project = tempProject({ baseUrl: shop.url });
  assert.equal((await exec('validate', project)).code, 0);

  const bad = tempProject({
    baseUrl: shop.url,
    scenes: {
      'noassert.scene.json': scene('noassert', [step('a', { path: '/' }, [])]),
      'ghost.scene.json': { ...scene('ghost', [step('a', { path: '/' }, [ok()])]), covers: ['no.such.feature'] },
    },
  });
  const r = await exec('validate', bad);
  assert.equal(r.code, 1);
  assert.match(r.text, /scene noassert: has no assertion/);
  assert.match(r.text, /scene ghost: covers unknown feature no\.such\.feature/);
});

test('validate fails when scenes declare covers but the coverage file is missing', async () => {
  const project = tempProject({ baseUrl: shop.url, config: { coverageFile: 'missing.json' } });
  const r = await exec('validate', project);
  assert.equal(r.code, 1);
  assert.match(r.text, /coverage file .*missing\.json not found/);
});

test('run against the example server: exit 0, results file and one-line summary', async () => {
  const project = tempProject({ baseUrl: shop.url });
  const r = await exec('run', project);
  assert.equal(r.code, 0, r.text);
  const file = results(project);
  assert.deepEqual({ ...file.summary, durationMs: 0 }, { total: 5, passed: 5, failed: 0, flaky: 0, skipped: 0, durationMs: 0 });
  assert.ok(r.lines.some((l) => l.event === 'e2e-demo.run.summary' && /^5 passed, 0 failed, 0 flaky, 0 skipped in \d+ ms$/.test(l.message)));
  assert.equal(JSON.stringify(file).includes(TOKEN), false);
  const second = await exec('run', project);
  assert.equal(second.code, 0, 'a second run passes too (scenes clean up their own data)');
});

test('run --tag, --scene and --parallel select and order scenes', async () => {
  const project = tempProject({ baseUrl: shop.url });
  assert.equal((await exec('run', project, ['--tag', 'smoke'])).code, 0);
  assert.deepEqual(results(project).scenes.map((s) => s.id), ['auth-failure', 'list-products']);
  assert.equal((await exec('run', project, ['--scene', 'missing-order', '--scene', 'create-order'])).code, 0);
  assert.deepEqual(results(project).scenes.map((s) => s.id), ['create-order', 'missing-order']);
  assert.equal((await exec('run', project, ['--parallel', '4'])).code, 0);
  assert.deepEqual(results(project).scenes.map((s) => s.id), ['auth-failure', 'create-order', 'list-products', 'missing-order', 'order-validation-error']);
});

test('run refuses an unknown scene, an empty selection and a bad --parallel', async () => {
  const project = tempProject({ baseUrl: shop.url });
  const unknown = await exec('run', project, ['--scene', 'nope']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.text, /unknown scene id nope; known: auth-failure/);
  assert.match((await exec('run', project, ['--tag', 'nothing'])).text, /no scenes selected .* for tags nothing/);
  assert.match((await exec('run', project, ['--parallel', '0'])).text, /--parallel must be an integer from 1 to 32, got 0/);
  assert.equal((await exec('run', project, ['--bogus'])).code, 1);
});

test('run exits 1 on a failed assertion and the failure names scene, step, path, expected, actual', async () => {
  const wrong = JSON.parse(readFileSync(join(tempProject({ baseUrl: shop.url }).dir, 'scenes', 'missing-order.scene.json'), 'utf8'));
  wrong.steps[0].expect[0].value = 200;
  const project = tempProject({ baseUrl: shop.url, scenes: { 'missing-order.scene.json': wrong } });
  const r = await exec('run', project);
  assert.equal(r.code, 1);
  const fail = r.lines.find((l) => l.event === 'e2e-demo.scene.fail');
  assert.equal(fail.sceneId, 'missing-order');
  assert.match(fail.message, /step unknown-id: status equals 200, actual 404/);
  assert.equal(results(project).summary.failed, 1);
});

test('run --bail skips the scenes after the first failure', async () => {
  const wrong = scene('a-first', [step('a', { path: '/products' }, [ok('status', 500)])], { tags: ['smoke'] });
  const project = tempProject({ baseUrl: shop.url, scenes: { 'a-first.scene.json': wrong } });
  const r = await exec('run', project, ['--bail']);
  assert.equal(r.code, 1);
  assert.deepEqual(results(project).summary, { ...results(project).summary, failed: 1, skipped: 5, passed: 0 });
});

test('the token is missing: run fails naming the env var and nothing is sent', async () => {
  const project = tempProject({ baseUrl: shop.url });
  const r = await exec('run', project, [], {});
  assert.equal(r.code, 1);
  assert.match(r.text, /environment variable SHOP_TOKEN/);
});

test('a scene that points at a host outside allowedHosts fails and never reaches it', async () => {
  const sneaky = scene('sneaky', [step('a', { path: 'http://localhost:1/x' }, [ok()])]);
  sneaky.steps[0].action.name = 'request';
  const project = tempProject({ baseUrl: shop.url, scenes: { 'sneaky.scene.json': sneaky } });
  const r = await exec('run', project, ['--scene', 'sneaky']);
  assert.equal(r.code, 1);
  assert.match(r.text, /host localhost:1 is not in allowedHosts/);
});

test('flaky is a warning by default and a failure with failOnFlaky', async () => {
  const flaky = () => { let n = 0; return fakeDriver(() => { n += 1; return { status: n === 1 ? 500 : 200, headers: { 'content-type': 'application/json' }, body: { items: [{ id: 'p-1', priceCents: 5 }] } }; }); };
  const project = tempProject({ baseUrl: shop.url, config: { retries: 1, failOnFlaky: false } });
  const warn = capture();
  const a = await runSuite(loadConfig(project.configFile), { log: warn.log, driver: flaky(), sceneIds: ['list-products'] });
  assert.equal(a.exitCode, 0);
  assert.equal(a.summary.flaky, 1);
  assert.ok(warn.lines.some((l) => l.level === 'warn' && l.event === 'e2e-demo.run.summary'));

  const strict = tempProject({ baseUrl: shop.url, config: { retries: 1, failOnFlaky: true } });
  const b = await runSuite(loadConfig(strict.configFile), { log: capture().log, driver: flaky(), sceneIds: ['list-products'] });
  assert.equal(b.exitCode, 1);
});

test('coverage lists the uncovered feature and exits by minCoveragePercent', async () => {
  const project = tempProject({ baseUrl: shop.url });
  const r = await exec('coverage', project);
  assert.equal(r.code, 0);
  assert.match(r.text, /e2e-demo\.coverage\.uncovered products\.detail \(products\): Show one product: no scene covers it/);
  assert.match(r.text, /5\/6 features covered \(83\.3%\), minimum 0%/);
  assert.match(r.text, /products: 1\/2 covered/);
  assert.match(r.text, /orders: 3\/3 covered/);

  const exact = tempProject({ baseUrl: shop.url, config: { minCoveragePercent: 83.3 } });
  assert.equal((await exec('coverage', exact)).code, 0);
  const under = tempProject({ baseUrl: shop.url, config: { minCoveragePercent: 90 } });
  const u = await exec('coverage', under);
  assert.equal(u.code, 1);
  assert.equal(u.lines.find((l) => l.event === 'e2e-demo.coverage.summary').level, 'error');
});

test('coverage exits 1 when a scene names an unknown feature', async () => {
  const project = tempProject({ baseUrl: shop.url, scenes: { 'ghost.scene.json': { ...scene('ghost', [step('a', { path: '/' }, [ok()])]), covers: ['ghost.feature'] } } });
  const r = await exec('coverage', project);
  assert.equal(r.code, 1);
  assert.match(r.text, /scene ghost covers unknown feature ghost\.feature/);
});

test('coverage with every declared feature covered is 100 percent', async () => {
  const project = tempProject({ baseUrl: shop.url, config: { minCoveragePercent: 100 } });
  writeFileSync(join(project.dir, 'coverage.json'), JSON.stringify({ features: ['products.list', 'orders.create', 'orders.read', 'orders.validate', 'auth.required'].map((id) => ({ id, title: id, area: id.split('.')[0] })) }));
  assert.equal((await exec('coverage', project)).code, 0);
});

test('unknown commands and unreadable configs exit 1 with a message', async () => {
  const { log, lines } = capture();
  assert.equal(await runCommand('deploy', [], log), 1);
  assert.match(lines[0].message, /unknown command deploy; use one of init, list, validate, run, coverage/);
  const missing = capture();
  assert.equal(await runCommand('run', ['--config', join(tempDir(), 'none.json')], missing.log), 1);
  assert.match(missing.lines.at(-1).message, /cannot read config .*none\.json/);
});
