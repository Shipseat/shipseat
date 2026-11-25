import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { parseArgs, planCommand, applyCommand, statusCommand, drainCommand, checkCommand } from '../src/cli.mjs';
import { makeTmp, NOW } from './helpers.mjs';

const pkg = fileURLToPath(new URL('..', import.meta.url));
const ex = (f) => join(pkg, 'examples', f);
const tmp = makeTmp();
after(() => tmp.remove());

function ctx() {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'cli', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  return { log, lines, now: () => NOW, events: () => lines.map((l) => l.event) };
}
const withState = async (file, fn) => {
  const before = process.env.RUNNER_POOL_STATE;
  process.env.RUNNER_POOL_STATE = file;
  try { return await fn(); } finally { if (before === undefined) delete process.env.RUNNER_POOL_STATE; else process.env.RUNNER_POOL_STATE = before; }
};
const common = ['--config', ex('runner-pool.config.json'), '--providers', ex('providers.mjs')];

test('parseArgs: values, flags, positionals, errors', () => {
  assert.deepEqual(parseArgs(['x', '--a', '1', '--f'], { values: ['a'], flags: ['f'] }), { positional: ['x'], values: { a: '1' }, flags: { f: true } });
  assert.throws(() => parseArgs(['--zzz']), /unknown option --zzz/);
  assert.throws(() => parseArgs(['--a'], { values: ['a'] }), /--a needs a value/);
});

test('check: valid config, spend warning, bad config, bad demand file', async () => {
  const c = ctx();
  assert.equal(await checkCommand(['--config', ex('runner-pool.config.json'), '--demand-file', ex('demand-busy.json')], c), 0);
  assert.deepEqual(c.events(), ['runner-pool.check.ok']);
  const tight = join(tmp.dir, 'tight.json');
  writeFileSync(tight, JSON.stringify({ maxRunners: 5, maxSpendPerDay: 10 }));
  const c3 = ctx();
  await checkCommand(['--config', tight], c3);
  assert.ok(c3.events().includes('runner-pool.check.spend-binds'));
  const bad = join(tmp.dir, 'bad.json');
  writeFileSync(bad, JSON.stringify({ minRunners: 9, maxRunners: 2 }));
  await assert.rejects(checkCommand(['--config', bad], ctx()), /minRunners \(9\) must not exceed maxRunners \(2\)/);
  const demandBad = join(tmp.dir, 'demand-bad.json');
  writeFileSync(demandBad, '{}');
  await assert.rejects(checkCommand(['--demand-file', demandBad], ctx()), /demand file .*demand-bad\.json: queued/);
});

test('plan: works without providers, from an empty state, and changes nothing', async () => {
  const c = ctx();
  assert.equal(await planCommand(['--config', ex('runner-pool.config.json'), '--demand-file', ex('demand-busy.json')], c), 0);
  assert.ok(c.events().includes('runner-pool.plan.state'));
  assert.equal(c.lines.find((l) => l.event === 'runner-pool.plan.action').type, 'provision');
  await assert.rejects(planCommand(['--config', ex('runner-pool.config.json')], ctx()), /plan needs --demand-file/);
});

test('apply, status and drain against the example providers and a state file', async () => {
  const state = join(tmp.dir, 'state.json');
  await withState(state, async () => {
    const dry = ctx();
    assert.equal(await applyCommand([...common, '--demand-file', ex('demand-busy.json')], dry), 0);
    assert.ok(dry.events().includes('runner-pool.apply.dry-run'));
    assert.equal(existsSync(state), false, 'dry run writes nothing');

    const real = ctx();
    assert.equal(await applyCommand([...common, '--demand-file', ex('demand-busy.json'), '--execute'], real), 0);
    assert.match(real.lines.find((l) => l.event === 'runner-pool.apply.result').message, /2 done, 0 failed/);
    const stored = readFileSync(state, 'utf8');

    const repeat = ctx();
    assert.equal(await applyCommand([...common, '--demand-file', ex('demand-busy.json'), '--execute'], repeat), 0);
    assert.ok(repeat.events().includes('runner-pool.apply.noop'));
    assert.equal(readFileSync(state, 'utf8'), stored, 'second run changed nothing');

    const st = ctx();
    assert.equal(await statusCommand(common, st), 0);
    assert.equal(st.lines.filter((l) => l.event === 'runner-pool.status.runner').length, 2);

    const dryDrain = ctx();
    assert.equal(await drainCommand(['shop-runner-0-0', ...common], dryDrain), 0);
    assert.ok(dryDrain.events().includes('runner-pool.drain.dry-run'));
    assert.equal(await drainCommand(['shop-runner-0-0', ...common, '--execute'], ctx()), 0);
    const again = ctx();
    await drainCommand(['shop-runner-0-0', ...common, '--execute'], again);
    assert.ok(again.events().includes('runner-pool.drain.noop'));
    await assert.rejects(drainCommand(['ghost', ...common, '--execute'], ctx()), /cannot drain ghost/);
    await assert.rejects(drainCommand([...common], ctx()), /usage: drain <id>/);
  });
});

test('apply without providers or demand says what is missing', async () => {
  await assert.rejects(applyCommand(['--config', ex('runner-pool.config.json'), '--demand-file', ex('demand-busy.json')], ctx()), /apply needs statusStore from --providers/);
  await assert.rejects(applyCommand([...common], ctx()), /apply needs --demand-file <file> or a getDemand export/);
  await assert.rejects(applyCommand(['--config', ex('runner-pool.config.json'), '--providers', join(tmp.dir, 'missing.mjs')], ctx()), /cannot load providers module .*missing\.mjs/);
  const empty = join(tmp.dir, 'empty-providers.mjs');
  writeFileSync(empty, 'export const x = 1;\n');
  await assert.rejects(applyCommand(['--config', ex('runner-pool.config.json'), '--providers', empty], ctx()), /must export createProviders/);
});

test('the quiet example demand drains the long-idle runner and leaves the busy one', async () => {
  const c = ctx();
  await planCommand(['--config', ex('runner-pool.config.json'), '--demand-file', ex('demand-quiet.json')], c);
  const actions = c.lines.filter((l) => l.event === 'runner-pool.plan.action');
  assert.deepEqual(actions.map((a) => a.type), ['drain']);
  assert.match(actions[0].message, /shop-runner-0-2/);
});

test('command entry files run as real processes and set the exit code', () => {
  const env = { ...process.env, RUNNER_POOL_STATE: join(tmp.dir, 'proc-state.json') };
  const node = (file, args) => spawnSync(process.execPath, [join(pkg, 'src', 'cmd', file), ...args], { cwd: tmp.dir, env, encoding: 'utf8' });
  const lastLine = (r) => JSON.parse(r.stdout.trim().split('\n').at(-1));
  const ok = node('check.mjs', ['--config', ex('runner-pool.config.json')]);
  assert.equal(ok.status, 0);
  assert.equal(lastLine(ok).event, 'runner-pool.check.ok');
  const apply = node('apply.mjs', [...common, '--demand-file', ex('demand-busy.json'), '--execute']);
  assert.equal(apply.status, 0);
  assert.ok(existsSync(env.RUNNER_POOL_STATE));
  const status = node('status.mjs', common);
  assert.equal(status.status, 0);
  assert.match(status.stdout, /2 runner\(s\)/);
  const fail = node('plan.mjs', ['--nope']);
  assert.equal(fail.status, 1);
  assert.equal(lastLine(fail).event, 'runner-pool.plan.fail');
});

test('install --dry-run changes nothing; install writes the starter config once', () => {
  const dir = join(tmp.dir, 'install');
  mkdirSync(dir);
  const install = (...a) => spawnSync(process.execPath, [join(pkg, 'install.mjs'), ...a], { cwd: dir, encoding: 'utf8' });
  const dry = install('--dry-run');
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /install\.config\.plan/);
  assert.equal(existsSync(join(dir, 'runner-pool.config.json')), false);
  assert.equal(install().status, 0);
  assert.equal(existsSync(join(dir, 'runner-pool.config.json')), true);
  assert.match(install().stdout, /config exists, left unchanged/);
});
