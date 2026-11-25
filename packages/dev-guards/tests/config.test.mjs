import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, loadConfig, validateConfig, withDefaults } from '../src/config.mjs';
import { tempDir } from './helpers.mjs';

test('defaults are valid and documented values', () => {
  assert.deepEqual(validateConfig(DEFAULTS), []);
  assert.deepEqual(DEFAULTS.protectedBranches, ['main', 'master']);
  assert.equal(DEFAULTS.maxFailuresBeforePushBlock, 3);
  assert.equal(DEFAULTS.blockForcePush, 'protected');
});

test('unknown keys and bad values are rejected with the key named', () => {
  const errs = validateConfig({
    surprise: 1, blockForcePush: 'sometimes', rules: { 'reset-hard': 'yes', nope: true },
    testCommandPatterns: ['('], maxFailuresBeforePushBlock: 0, stateDir: '../x', protectedBranches: 'main',
    pushExemptBranches: [1], mcpServers: 'x',
  }).join('\n');
  for (const needle of ['unknown key surprise', 'blockForcePush', 'rules.reset-hard', 'rules.nope', 'testCommandPatterns: (', 'maxFailuresBeforePushBlock', 'stateDir', 'protectedBranches', 'pushExemptBranches', 'mcpServers']) {
    assert.match(errs, new RegExp(needle.replace(/[()]/g, '\\$&')), needle);
  }
  assert.deepEqual(validateConfig([]), ['config must be an object']);
  assert.match(validateConfig({ stateDir: '/abs' })[0], /stateDir/);
});

test('loadConfig: missing file gives defaults, file overrides merge over them', (t) => {
  const dir = tempDir(t);
  assert.deepEqual(loadConfig(dir), withDefaults());
  writeFileSync(join(dir, 'dev-guards.config.json'), JSON.stringify({ protectedBranches: ['trunk'], rules: { 'reset-hard': false } }));
  const c = loadConfig(dir);
  assert.deepEqual(c.protectedBranches, ['trunk']);
  assert.equal(c.rules['reset-hard'], false);
  assert.equal(c.rules['clean-force'], true);
  assert.equal(c.stateDir, '.dev-guards');
});

test('loadConfig: invalid JSON and invalid content name the file', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'dev-guards.config.json');
  writeFileSync(file, '{ nope');
  assert.throws(() => loadConfig(dir), (e) => e.message.includes(file) && /JSON/.test(e.message));
  writeFileSync(file, '{"bogus": 1}');
  assert.throws(() => loadConfig(dir), (e) => e.message.includes(file) && e.message.includes('bogus'));
});

test('the bundled example config is valid', () => {
  const example = JSON.parse(readFileSync(new URL('../examples/dev-guards.config.json', import.meta.url), 'utf8'));
  assert.deepEqual(validateConfig(example), []);
});
