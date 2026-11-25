import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkCommand, parseArgs, planCommand, releaseCommand, runCommand, statusCommand } from '../src/cli.mjs';
import { example } from '../src/main.mjs';
import { PROVIDERS_MODULE, WORKER, makeWorld } from './helpers.mjs';

async function cliWorld(over) {
  const w = await makeWorld(over);
  globalThis.__nightTrainProviders = w.providers;
  const file = join(w.dir, 'night-train.config.json');
  writeFileSync(file, JSON.stringify({
    windowStart: '', windowEnd: '', repoDir: w.repoDir, lockFile: w.config.lockFile, stopFile: w.config.stopFile,
    worker: { command: process.execPath, args: [WORKER], timeoutMs: 20000, env: ['NT_MODE'] }, ...over?.config,
  }));
  return { w, args: ['--config', file, '--providers', PROVIDERS_MODULE] };
}

test('parseArgs: values, flags, positionals, errors', () => {
  const r = parseArgs(['x', '--config', 'c.json', '--execute'], { values: ['config'], flags: ['execute'] });
  assert.deepEqual(r, { positional: ['x'], values: { config: 'c.json' }, flags: { execute: true } });
  assert.throws(() => parseArgs(['--bogus'], {}), /unknown option --bogus/);
  assert.throws(() => parseArgs(['--config'], { values: ['config'] }), /--config needs a value/);
});

test('plan then run without --execute change nothing; run --execute delivers', async () => {
  const { w, args } = await cliWorld();
  assert.equal(await planCommand(args, { log: w.log }), 0);
  assert.ok(w.lines.some((l) => l.event === 'night-train.plan' && l.wouldRun === true));
  assert.equal(await runCommand(args, { log: w.log, env: { NT_MODE: 'ok' } }), 0);
  assert.equal((await w.workTracker.getItem('1')).state, 'open');
  assert.equal(await runCommand([...args, '--execute'], { log: w.log, env: { NT_MODE: 'ok' } }), 0);
  assert.equal((await w.workTracker.getItem('1')).state, 'delivered');
  assert.equal(await statusCommand(args, { log: w.log }), 0);
  const st = w.lines.findLast((l) => l.event === 'night-train.status');
  assert.equal(st.lastRun.outcome, 'delivered');
});

test('run exits 1 when the attempt fails', async () => {
  const { w, args } = await cliWorld();
  assert.equal(await runCommand([...args, '--execute'], { log: w.log, env: { NT_MODE: 'fail' } }), 1);
});

test('run needs a worker command and a providers module', async () => {
  const { w, args } = await cliWorld({ config: { worker: { command: '' } } });
  await assert.rejects(() => runCommand(args, { log: w.log }), /worker.command is not configured/);
  await assert.rejects(() => planCommand(['--config', args[1]], { log: w.log }), /--providers <module> is required/);
  await assert.rejects(() => planCommand(['--config', args[1], '--providers', join(w.dir, 'missing.mjs')], { log: w.log }), /cannot load providers module/);
});

test('release gives back a stuck claim, and is a no-op the second time', async () => {
  const { w, args } = await cliWorld();
  await w.workTracker.claim('1', w.config.owner);
  assert.equal(await releaseCommand(['1', ...args], { log: w.log }), 0);
  assert.equal((await w.workTracker.getItem('1')).state, 'open');
  assert.equal(await releaseCommand(['1', ...args], { log: w.log }), 0);
  assert.ok(w.lines.some((l) => l.event === 'night-train.release.noop'));
  await assert.rejects(() => releaseCommand(args, { log: w.log }), /usage: release <item>/);
});

test('release refuses while a live run holds the lock', async () => {
  const { w, args } = await cliWorld();
  await w.workTracker.claim('1', w.config.owner);
  writeFileSync(w.config.lockFile, '{}');
  await assert.rejects(() => releaseCommand(['1', ...args], { log: w.log }), /a run holds the lock/);
  assert.equal((await w.workTracker.getItem('1')).state, 'claimed');
});

test('check passes for a healthy setup and names every problem otherwise', async () => {
  const { w, args } = await cliWorld();
  assert.equal(await checkCommand(args, { log: w.log }), 0);
  const bad = await cliWorld({ config: { repoDir: join('no', 'such', 'dir'), worker: { command: '' } } });
  assert.equal(await checkCommand(bad.args, { log: bad.w.log }), 1);
  const problems = bad.w.lines.filter((l) => l.event === 'night-train.check.problem').map((l) => l.message);
  assert.ok(problems.some((p) => p.includes('worker.command is not configured')));
  assert.ok(problems.some((p) => p.includes('repoDir is not a directory')));
});

test('check refuses a tracker without atomic-claim', async () => {
  const { w, args } = await cliWorld();
  const base = w.workTracker;
  globalThis.__nightTrainProviders = { ...w.providers, workTracker: { listItems: (o) => base.listItems(o), getItem: (i) => base.getItem(i), createItem: (x) => base.createItem(x), updateItem: (i, p) => base.updateItem(i, p), addComment: (i, b) => base.addComment(i, b) } };
  assert.equal(await checkCommand(args, { log: w.log }), 1);
  assert.ok(w.lines.some((l) => l.event === 'night-train.check.problem' && /lacks atomic-claim/.test(l.message)));
});

test('the bundled example runs end to end', async () => {
  const lines = [];
  const { createLogger } = await import('@shipseat/log');
  const log = createLogger({ repo: 't', component: 'night-train', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const r = await example({ log });
  assert.equal(r.outcome, 'delivered');
  assert.equal(r.code, 0);
});
