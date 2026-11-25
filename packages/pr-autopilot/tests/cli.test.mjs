import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, stepCommand, watchCommand, statusCommand, explainCommand, checkCommand } from '../src/cli.mjs';
import { memoryLog } from './helpers.mjs';

const providers = fileURLToPath(new URL('../examples/providers.mjs', import.meta.url));
const fixerStub = async () => ({ ok: true, exitCode: 0, timedOut: false, output: '' });
const tmp = () => mkdtempSync(join(tmpdir(), 'pr-autopilot-cli-'));
const writeConfig = (obj) => { const f = join(tmp(), 'cfg.json'); writeFileSync(f, JSON.stringify({ stopFile: join(tmp(), 'stop'), ...obj })); return f; };
const fixerCfg = { fixer: { command: 'fixer-stub' } };

test('parseArgs handles values, flags, positionals and rejects unknown options', () => {
  const a = parseArgs(['7', '--execute', '--config', 'x.json'], { values: ['config'], flags: ['execute'] });
  assert.deepEqual(a, { positional: ['7'], values: { config: 'x.json' }, flags: { execute: true } });
  assert.throws(() => parseArgs(['--nope'], {}), /unknown option --nope/);
  assert.throws(() => parseArgs(['--config'], { values: ['config'] }), /--config needs a value/);
});

test('step without --execute prints the plan and changes nothing', async () => {
  const { log, lines } = memoryLog();
  const code = await stepCommand(['1', '--providers', providers, '--config', writeConfig(fixerCfg)], { log });
  assert.equal(code, 0);
  const plan = lines.find((l) => l.event === 'autopilot.plan');
  assert.deepEqual(plan.actions, ['run-fixer']);
  assert.equal(plan.dryRun, true);
  assert.ok(lines.some((l) => l.event === 'autopilot.dry-run'));
});

test('step --execute runs the injected fixer and reports a failed one with exit 1', async () => {
  const { log, lines } = memoryLog();
  const code = await stepCommand(['1', '--execute', '--providers', providers, '--config', writeConfig(fixerCfg)], { log, runFixer: fixerStub });
  assert.equal(code, 1, 'the stub does not push, so the head did not move');
  assert.ok(lines.some((l) => l.event === 'autopilot.action.run-fixer.fail'));
});

test('step usage and provider errors name the problem', async () => {
  const { log } = memoryLog();
  await assert.rejects(stepCommand([], { log }), /usage: step/);
  await assert.rejects(stepCommand(['1'], { log }), /--providers <module> is required/);
  await assert.rejects(stepCommand(['1', '--providers', join(tmp(), 'nope.mjs')], { log }), /cannot load providers module .*nope\.mjs/);
  const empty = join(tmp(), 'empty.mjs');
  writeFileSync(empty, 'export const x = 1;\n');
  await assert.rejects(stepCommand(['1', '--providers', empty], { log }), /must export createProviders/);
  const partial = join(tmp(), 'partial.mjs');
  writeFileSync(partial, 'export function createProviders() { return { notifier: {} }; }\n');
  await assert.rejects(stepCommand(['1', '--providers', partial], { log }), /did not return changeReview/);
});

test('watch --once with the example provider plans one change', async () => {
  const { log, lines } = memoryLog();
  const code = await watchCommand(['--once', '--providers', providers, '--config', writeConfig(fixerCfg)], { log });
  assert.equal(code, 0);
  assert.equal(lines.filter((l) => l.event === 'autopilot.plan').length, 1);
});

test('status prints stored state, and says so when there is none', async () => {
  const { log, lines } = memoryLog();
  assert.equal(await statusCommand(['--providers', providers, '--config', writeConfig({})], { log }), 0);
  assert.ok(lines.some((l) => l.event === 'autopilot.state.none'));
  assert.equal(await statusCommand(['1', '--providers', providers, '--config', writeConfig({})], { log }), 0);
  assert.ok(lines.filter((l) => l.event === 'autopilot.state.none').length >= 2);
  await assert.rejects(statusCommand(['1', '2', '--providers', providers], { log }), /usage: status/);
});

test('explain says why a change is not mergeable', async () => {
  const { log, lines } = memoryLog();
  assert.equal(await explainCommand(['1', '--providers', providers, '--config', writeConfig(fixerCfg)], { log }), 0);
  const head = lines.find((l) => l.event === 'autopilot.explain');
  assert.match(head.message, /would be fixing/);
  const reasons = lines.filter((l) => l.event === 'autopilot.explain.reason').map((l) => l.message);
  assert.ok(reasons.some((r) => /autoMerge is off/.test(r)));
  assert.ok(reasons.some((r) => /checks are failing/.test(r)));
  await assert.rejects(explainCommand([], { log }), /usage: explain/);
});

test('check passes on a good config and reports the kill switch', async () => {
  const { log, lines } = memoryLog();
  assert.equal(await checkCommand(['--config', writeConfig(fixerCfg)], { log }), 0);
  assert.ok(lines.some((l) => l.event === 'check.kill-switch' && /kill switch off/.test(l.message)));
  assert.ok(lines.some((l) => l.event === 'check.identities'));
  assert.ok(lines.some((l) => l.event === 'check.result' && /autoMerge is off/.test(l.message)));
});

test('check fails on equal identities with autoMerge, unknown keys, bad JSON and a missing stop directory', async () => {
  const { log, lines } = memoryLog();
  assert.equal(await checkCommand(['--config', writeConfig({ autoMerge: true, authorIdentity: 'same-bot', reviewerIdentity: 'same-bot' })], { log }), 1);
  assert.ok(lines.some((l) => l.level === 'error' && /reviewerIdentity equals authorIdentity/.test(l.message)));
  assert.equal(await checkCommand(['--config', writeConfig({ nonsense: 1 })], { log }), 1);
  const bad = join(tmp(), 'bad.json');
  writeFileSync(bad, '{');
  assert.equal(await checkCommand(['--config', bad], { log }), 1);
  assert.equal(await checkCommand(['--config', writeConfig({ stopFile: join(tmp(), 'missing-dir', 'stop') })], { log }), 1);
  assert.ok(lines.some((l) => l.event === 'check.kill-switch' && l.level === 'error'));
});

test('check warns when the kill switch file exists and when no fixer is set', async () => {
  const { log, lines } = memoryLog();
  const stop = join(tmp(), 'stop');
  writeFileSync(stop, 'x');
  assert.equal(await checkCommand(['--config', writeConfig({ stopFile: stop })], { log }), 0);
  assert.ok(lines.some((l) => l.event === 'check.kill-switch' && l.level === 'warn' && /kill switch is ON/.test(l.message)));
  assert.ok(lines.some((l) => l.event === 'check.fixer' && l.level === 'warn'));
});

test('check with providers verifies them and reports a missing provider module', async () => {
  const { log, lines } = memoryLog();
  assert.equal(await checkCommand(['--providers', providers, '--config', writeConfig(fixerCfg)], { log }), 0);
  assert.equal(await checkCommand(['--providers', join(tmp(), 'gone.mjs'), '--config', writeConfig(fixerCfg)], { log }), 1);
  assert.ok(lines.some((l) => l.event === 'check.providers' && /gone\.mjs/.test(l.message)));
});
