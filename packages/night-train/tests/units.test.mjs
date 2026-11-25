import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, utimesSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { DEFAULTS, loadConfig, renderBranch, resolveConfig, validateConfig } from '../src/config.mjs';
import { acquireLock, inWindow, lockState, releaseLock } from '../src/gates.mjs';
import { validateReport, validateTask } from '../src/schema.mjs';
import { buildEnv, lastLine } from '../src/exec.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'nt-unit-'));

test('defaults are valid and match the spec', () => {
  const { config, errors } = validateConfig({});
  assert.deepEqual(errors, []);
  assert.equal(config.maxItemsPerRun, 1);
  assert.equal(config.maxAttempts, 3);
  assert.equal(config.allowUnsafeClaim, false);
  assert.equal(DEFAULTS.worker.command, '');
});

test('unknown keys are rejected at every level, naming the key', () => {
  const { errors } = validateConfig({ nope: 1, worker: { command: 'x', shell: true }, labels: { extra: [] } });
  assert.ok(errors.includes('unknown key nope'));
  assert.ok(errors.includes('unknown key worker.shell'));
  assert.ok(errors.includes('unknown key labels.extra'));
});

test('bad values are named', () => {
  const { errors } = validateConfig({
    maxAttempts: 0, maxQuotaPercent: 120, windowStart: '25:00', windowEnd: '06:00',
    worker: { env: ['ok', 'bad name'] }, verifyCommands: [{ command: 'x' }, 'npm test'],
    branchTemplate: 'work/fixed', states: { delivered: 'done' }, protectedBranches: ['work/1-1'],
  });
  for (const m of ['maxAttempts', 'maxQuotaPercent', 'windowStart and windowEnd', 'worker.env', 'verifyCommands[0]', 'verifyCommands[1]', 'branchTemplate must contain {id}', 'states.delivered']) {
    assert.ok(errors.some((e) => e.includes(m)), `expected an error about ${m}: ${errors.join(' | ')}`);
  }
  assert.ok(validateConfig({ windowStart: '06:00', windowEnd: '06:00' }).errors.some((e) => e.includes('must differ')));
  assert.ok(validateConfig({ branchTemplate: 'main-{id}', protectedBranches: ['main-x'] }).errors.some((e) => e.includes('protected')));
  assert.ok(validateConfig('text').errors.length);
});

test('resolveConfig throws one error listing the problems; loadConfig handles missing files', () => {
  assert.throws(() => resolveConfig({ maxAttempts: 'many' }), /maxAttempts must be a number/);
  const dir = tmp();
  assert.equal(loadConfig(undefined, dir).maxAttempts, 3);
  assert.throws(() => loadConfig(join(dir, 'missing.json')), /config file not found/);
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{oops');
  assert.throws(() => loadConfig(bad), /cannot read config/);
  const good = join(dir, 'night-train.config.json');
  writeFileSync(good, JSON.stringify({ maxAttempts: 5 }));
  assert.equal(loadConfig(undefined, dir).maxAttempts, 5);
});

test('renderBranch makes the item id branch-safe', () => {
  assert.equal(renderBranch('nt/{id}-{attempt}', 'ORD 7/x', 2), 'nt/ORD-7-x-2');
});

test('inWindow: same-day window', () => {
  const at = (hm) => new Date(`2026-03-10T${hm}:00Z`);
  assert.equal(inWindow(at('09:00'), '09:00', '17:00'), true);
  assert.equal(inWindow(at('16:59'), '09:00', '17:00'), true);
  assert.equal(inWindow(at('17:00'), '09:00', '17:00'), false);
  assert.equal(inWindow(at('08:59'), '09:00', '17:00'), false);
});

test('inWindow: window that wraps midnight', () => {
  const at = (hm) => new Date(`2026-03-10T${hm}:00Z`);
  assert.equal(inWindow(at('22:00'), '22:00', '06:00'), true);
  assert.equal(inWindow(at('23:59'), '22:00', '06:00'), true);
  assert.equal(inWindow(at('00:00'), '22:00', '06:00'), true);
  assert.equal(inWindow(at('05:59'), '22:00', '06:00'), true);
  assert.equal(inWindow(at('06:00'), '22:00', '06:00'), false);
  assert.equal(inWindow(at('12:00'), '22:00', '06:00'), false);
  assert.equal(inWindow(at('21:59'), '22:00', '06:00'), false);
});

test('inWindow: empty window means always', () => {
  assert.equal(inWindow(new Date(), '', ''), true);
});

test('lock: exclusive, owner-only release, stale takeover', () => {
  const file = join(tmp(), 'sub', 'run.lock');
  const a = acquireLock(file, { staleSeconds: 60, runId: 'a' });
  assert.deepEqual(a, { ok: true, tookOver: false });
  const b = acquireLock(file, { staleSeconds: 60, runId: 'b' });
  assert.equal(b.ok, false);
  assert.equal(lockState(file, 60).held, true);
  releaseLock(file, 'b');
  assert.equal(existsSync(file), true, 'not the owner, lock stays');
  const old = new Date(Date.now() - 120 * 1000);
  utimesSync(file, old, old);
  assert.equal(lockState(file, 60).stale, true);
  const c = acquireLock(file, { staleSeconds: 60, runId: 'c' });
  assert.deepEqual(c, { ok: true, tookOver: true });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).runId, 'c');
  releaseLock(file, 'c');
  assert.equal(existsSync(file), false);
  assert.deepEqual(lockState(file, 60), { held: false, stale: false });
  releaseLock(file, 'c');
});

test('task and report schemas', () => {
  const task = { item: { id: '1' }, branch: 'b', attempt: 1, constraints: {} };
  assert.deepEqual(validateTask(task), []);
  assert.ok(validateTask({ ...task, attempt: 0 }).length);
  assert.ok(validateTask({ ...task, extra: 1 }).some((e) => e.includes('unknown field extra')));
  assert.ok(validateTask(null).length);
  const rep = { outcome: 'done', summary: 's', filesChanged: ['a'], attemptNotes: [] };
  assert.deepEqual(validateReport(rep), []);
  assert.ok(validateReport({ ...rep, outcome: 'maybe' }).length);
  assert.ok(validateReport({ ...rep, filesChanged: [1] }).length);
  assert.ok(validateReport({ ...rep, extra: 1 }).length);
  assert.ok(validateReport([]).length);
});

test('buildEnv copies only the base and named variables', () => {
  const env = buildEnv(['A'], { PATH: '/bin', A: '1', B: '2' }, { C: '3' });
  assert.deepEqual(env, { PATH: '/bin', A: '1', C: '3' });
  assert.equal(lastLine('x\n\n  y  \n\n'), 'y');
  assert.equal(lastLine(''), '');
});

test('manifest is valid and lists every command', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
  assert.deepEqual(Object.keys(m.commands).sort(), ['check', 'example', 'plan', 'release', 'run', 'status']);
  for (const c of Object.values(m.commands)) assert.ok(existsSync(fileURLToPath(new URL(`../${c.entry}`, import.meta.url))), c.entry);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../src', import.meta.url))), []);
});
