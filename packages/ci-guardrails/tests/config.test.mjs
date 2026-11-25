import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS, resolveConfig, validateConfig, loadConfig } from '../src/config.mjs';

const errors = (o) => validateConfig(o).errors;

test('empty config gives the documented defaults', () => {
  const c = resolveConfig({});
  assert.equal(c.defaultBranch, 'main');
  assert.equal(c.failuresToAlarm, 1);
  assert.equal(c.successesToRecover, 1);
  assert.equal(c.alert.label, 'ci-red');
  assert.equal(c.rules['timeout-required'].maxMinutes, 60);
  assert.equal(c.monitors.file, 'monitors.json');
  assert.deepEqual(c, JSON.parse(JSON.stringify(DEFAULTS)));
});

test('partial rule settings merge with the defaults and do not touch DEFAULTS', () => {
  const c = resolveConfig({ rules: { 'timeout-required': { maxMinutes: 10 } } });
  assert.deepEqual(c.rules['timeout-required'], { enabled: true, severity: 'error', maxMinutes: 10 });
  c.rules['timeout-required'].maxMinutes = 99;
  assert.equal(DEFAULTS.rules['timeout-required'].maxMinutes, 60);
});

test('unknown keys are rejected at every level, with the full path', () => {
  assert.deepEqual(errors({ nope: 1 }), ['unknown key nope']);
  assert.deepEqual(errors({ rules: { 'timeout-required': { nope: 1 } } }), ['unknown key rules.timeout-required.nope']);
  assert.deepEqual(errors({ rules: { 'made-up-rule': {} } }), ['unknown key rules.made-up-rule']);
  assert.deepEqual(errors({ alert: { colour: 'x' } }), ['unknown key alert.colour']);
  assert.deepEqual(errors({ monitors: { retries: 2 } }), ['unknown key monitors.retries']);
});

test('wrong types are rejected', () => {
  assert.ok(errors({ defaultBranch: 5 }).includes('defaultBranch must be a string'));
  assert.ok(errors({ protectedBranches: 'x' }).includes('protectedBranches must be an array'));
  assert.ok(errors({ rules: 'x' }).includes('rules must be an object'));
  assert.ok(errors({ rules: { unparsed: { enabled: 'yes' } } }).includes('rules.unparsed.enabled must be a boolean'));
});

test('value checks', () => {
  assert.ok(errors({ failuresToAlarm: 0 }).includes('failuresToAlarm must be a positive integer'));
  assert.ok(errors({ successesToRecover: 1.5 }).includes('successesToRecover must be a positive integer'));
  assert.ok(errors({ rules: { 'timeout-required': { maxMinutes: 0 } } }).some((e) => /maxMinutes/.test(e)));
  assert.ok(errors({ rules: { unparsed: { severity: 'fatal' } } }).includes('rules.unparsed.severity must be error or warn'));
  assert.ok(errors({ protectedBranches: [''] }).some((e) => /protectedBranches/.test(e)));
  assert.ok(errors({ neverCancel: [5] }).some((e) => /neverCancel\[0\]/.test(e)));
  assert.ok(errors({ neverCancel: [{ workflow: 'x', extra: 1 }] }).some((e) => /neverCancel\[0\]/.test(e)));
  assert.deepEqual(errors({ neverCancel: ['x', { workflow: 'y', branch: 'b' }, { workflow: 'z' }] }), []);
  assert.ok(errors({ stateKey: '' }).includes('stateKey must not be empty'));
  assert.ok(errors({ alert: { label: '' } }).includes('alert.label must not be empty'));
  assert.ok(errors({ monitors: { intervalMinSeconds: 100, intervalMaxSeconds: 10 } }).some((e) => /intervalMinSeconds/.test(e)));
});

test('a non-object config is an error, and resolveConfig throws one message listing all problems', () => {
  assert.deepEqual(errors([]), ['config must be an object']);
  assert.throws(() => resolveConfig({ a: 1, b: 2 }), /ci-guardrails config: unknown key a; unknown key b/);
});

test('loadConfig: missing default file means defaults, missing explicit file is an error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cig-'));
  try {
    assert.equal(loadConfig(undefined, dir).defaultBranch, 'main');
    assert.throws(() => loadConfig(join(dir, 'nope.json')), /config file not found: .*nope\.json/);
    writeFileSync(join(dir, 'ci-guardrails.config.json'), JSON.stringify({ defaultBranch: 'trunk' }));
    assert.equal(loadConfig(undefined, dir).defaultBranch, 'trunk');
    writeFileSync(join(dir, 'bad.json'), '{oops');
    assert.throws(() => loadConfig(join(dir, 'bad.json')), /cannot read config .*bad\.json/);
    writeFileSync(join(dir, 'unknown.json'), JSON.stringify({ wat: 1 }));
    assert.throws(() => loadConfig(join(dir, 'unknown.json')), /unknown key wat/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
