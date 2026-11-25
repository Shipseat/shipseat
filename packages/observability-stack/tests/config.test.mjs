import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, isPinnedImage, loadConfig, validateConfig, withDefaults } from '../src/config.mjs';
import { workspace } from './helpers.mjs';

const ok = { allowedEmails: ['a@example.com'] };

test('minimal config with an allow-list is valid and defaults fill in', () => {
  assert.deepEqual(validateConfig(ok), []);
  assert.equal(withDefaults(ok).retentionDays, DEFAULTS.retentionDays);
});

test('the shipped defaults themselves validate', () => {
  assert.deepEqual(validateConfig(DEFAULTS), []);
});

test('missing or empty allow-list is rejected', () => {
  assert.match(validateConfig({}).join(), /allowedEmails is required/);
  assert.match(validateConfig({ allowedEmails: [] }).join(), /allowedEmails is required/);
});

test('bad emails are rejected and named', () => {
  const e = validateConfig({ allowedEmails: ['good@example.com', 'not-an-email', 'a@b', 42] }).join();
  assert.match(e, /"not-an-email"/);
  assert.match(e, /"a@b"/);
  assert.match(e, /42/);
});

test('duplicate emails differing only by case are rejected', () => {
  assert.match(validateConfig({ allowedEmails: ['A@example.com', 'a@example.com'] }).join(), /duplicates/);
});

test('floating image tags are rejected', () => {
  for (const bad of ['grafana/loki:latest', 'grafana/loki', '', 'grafana/loki:', 'has space:1']) {
    assert.match(validateConfig({ ...ok, images: { loki: bad } }).join(), /images\.loki must be pinned/, bad);
  }
  assert.deepEqual(validateConfig({ ...ok, images: { loki: 'registry:5000/loki:3.2.1' } }), []);
  assert.equal(isPinnedImage(`grafana/loki@sha256:${'a'.repeat(64)}`), true);
  assert.equal(isPinnedImage('registry:5000/loki'), false);
});

test('bad numbers, ports, urls and unknown fields are rejected', () => {
  const e = validateConfig({ ...ok, retentionDays: 0, batchSize: 'x', pollSeconds: 0, ports: { proxy: 70000, loki: 'x', extra: 1 }, lokiUrl: 'ftp://x', publicUrl: 'nope', surprise: 1, images: { other: 'a:1' } }).join();
  for (const part of ['retentionDays', 'batchSize', 'pollSeconds', 'ports.proxy', 'ports.loki', 'unknown port extra', 'lokiUrl', 'publicUrl', 'unknown field surprise', 'unknown image other']) assert.match(e, new RegExp(part));
});

test('ports.loki may be null (not published)', () => {
  assert.deepEqual(validateConfig({ ...ok, ports: { loki: null } }), []);
});

test('non-object config is rejected', () => {
  assert.deepEqual(validateConfig([]), ['config must be an object']);
});

test('loadConfig resolves relative paths against the config file and lowercases emails', () => {
  const { dir } = workspace();
  writeFileSync(join(dir, 'c.json'), JSON.stringify({ allowedEmails: ['Owner' + '@Example.com'], outDir: 'o' }));
  const c = loadConfig(join(dir, 'c.json'));
  assert.equal(c.outDir, join(dir, 'o'));
  assert.equal(c.logDir, join(dir, 'logs'));
  assert.deepEqual(c.allowedEmails, ['owner@example.com']);
});

test('loadConfig errors name the file', () => {
  const { dir } = workspace();
  assert.throws(() => loadConfig(join(dir, 'missing.json')), /missing\.json/);
  writeFileSync(join(dir, 'bad.json'), '{ nope');
  assert.throws(() => loadConfig(join(dir, 'bad.json')), /bad\.json/);
  writeFileSync(join(dir, 'inv.json'), JSON.stringify({ allowedEmails: [] }));
  assert.throws(() => loadConfig(join(dir, 'inv.json')), /inv\.json.*allowedEmails/);
});
