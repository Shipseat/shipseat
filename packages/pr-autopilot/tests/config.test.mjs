import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS, validateConfig, loadConfig } from '../src/config.mjs';
import { globToRegExp, matchesAny } from '../src/glob.mjs';

test('defaults are valid and auto-merge is off', () => {
  const { config, errors } = validateConfig({});
  assert.deepEqual(errors, []);
  assert.equal(config.autoMerge, false);
  assert.equal(config.maxFixAttempts, 3);
  assert.equal(config.requiredApprovals, 1);
  assert.notEqual(config.reviewerIdentity, config.authorIdentity);
});

test('defaults object is frozen at the top and not shared with callers', () => {
  const { config } = validateConfig({});
  config.mergeBranches.push('x');
  assert.deepEqual(DEFAULTS.mergeBranches, ['main']);
  assert.ok(Object.isFrozen(DEFAULTS));
});

test('unknown keys are rejected, at the top and inside fixer', () => {
  const { errors } = validateConfig({ autoMerg: true, fixer: { comand: 'x' } });
  assert.ok(errors.includes('unknown key autoMerg'));
  assert.ok(errors.includes('unknown key fixer.comand'));
});

test('autoMerge with reviewer identity equal to author identity is rejected', () => {
  const { errors } = validateConfig({ autoMerge: true, authorIdentity: 'same-bot', reviewerIdentity: 'same-bot' });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /reviewerIdentity equals authorIdentity/);
});

test('equal identities are tolerated while autoMerge is off', () => {
  assert.deepEqual(validateConfig({ authorIdentity: 'same-bot', reviewerIdentity: 'same-bot' }).errors, []);
});

test('autoMerge must be a real boolean, not a string', () => {
  assert.ok(validateConfig({ autoMerge: 'true' }).errors.includes('autoMerge must be true or false'));
});

test('autoMerge with an empty mergeBranches list is rejected', () => {
  assert.match(validateConfig({ autoMerge: true, mergeBranches: [] }).errors.join(), /mergeBranches is empty/);
});

test('numbers, labels, identities and fixer fields are validated', () => {
  const { errors } = validateConfig({
    maxFixAttempts: -1, requiredApprovals: 0, intervalSeconds: 0, authorIdentity: 'has space', stateKey: '',
    holdLabel: 'same', needsHumanLabel: 'same', fixer: { command: 7, args: [1], timeoutMs: 5, env: ['bad name'] },
  });
  for (const part of ['maxFixAttempts', 'requiredApprovals', 'intervalSeconds', 'authorIdentity', 'stateKey', 'must all differ', 'fixer.command', 'fixer.args', 'fixer.timeoutMs', 'fixer.env']) {
    assert.ok(errors.some((e) => e.includes(part)), `expected an error mentioning ${part}`);
  }
});

test('non-object config and non-object fixer are errors', () => {
  assert.deepEqual(validateConfig([]).errors, ['config must be an object']);
  assert.ok(validateConfig({ fixer: 'x' }).errors.includes('fixer must be an object'));
});

test('loadConfig reads a file, names the file on every failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-autopilot-cfg-'));
  const good = join(dir, 'good.json');
  writeFileSync(good, JSON.stringify({ maxFixAttempts: 2 }));
  assert.equal(loadConfig(good).maxFixAttempts, 2);
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{ nope');
  assert.throws(() => loadConfig(bad), /cannot read config .*bad\.json/);
  const unknown = join(dir, 'unknown.json');
  writeFileSync(unknown, JSON.stringify({ surprise: 1 }));
  assert.throws(() => loadConfig(unknown), /invalid config .*unknown\.json.*unknown key surprise/);
  assert.throws(() => loadConfig(join(dir, 'missing.json')), /cannot read config .*missing\.json/);
});

test('glob: star stays in a segment, double star crosses, question mark is one char', () => {
  assert.ok(globToRegExp('src/*.js').test('src/a.js'));
  assert.ok(!globToRegExp('src/*.js').test('src/deep/a.js'));
  assert.ok(globToRegExp('src/**').test('src/deep/er/a.js'));
  assert.ok(globToRegExp('**/*.lock').test('a.lock'));
  assert.ok(globToRegExp('**/*.lock').test('x/y/a.lock'));
  assert.ok(globToRegExp('a?c').test('abc'));
  assert.ok(!globToRegExp('a?c').test('a/c'));
  assert.ok(!globToRegExp('a.c').test('abc'));
});

test('glob: matchesAny normalises separators and a leading ./', () => {
  assert.ok(matchesAny('.github\\workflows\\ci.yml', ['.github/**']));
  assert.ok(matchesAny('./db/migrations/001.sql', ['db/migrations/**']));
  assert.ok(!matchesAny('src/cart.txt', ['.github/**', 'db/**']));
  assert.ok(!matchesAny('src/cart.txt', []));
});
