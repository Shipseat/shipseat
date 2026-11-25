import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePluginManifest, validateConfig } from '../src/contract.mjs';
import { assertShape } from '../src/ports.mjs';

const good = {
  protocol: 1, name: 'demo-plugin', version: '1.0.0', role: 'reference', description: 'd',
  commands: { go: { entry: 'src/go.mjs' } },
  provides: [{ port: 'notifier', name: 'memory', capabilities: ['threads'] }],
  requires: [{ port: 'workTracker', capabilities: ['atomic-claim'] }],
};

test('a good manifest is valid', () => assert.deepEqual(validatePluginManifest(good), []));

test('bad manifests are rejected with a reason', () => {
  const cases = [
    [{ ...good, protocol: 2 }, /protocol/],
    [{ ...good, name: 'Bad Name' }, /name/],
    [{ ...good, version: '1' }, /version/],
    [{ ...good, role: 'boss' }, /role/],
    [{ ...good, commands: {} }, /commands/],
    [{ ...good, commands: { go: { entry: '../escape.mjs' } } }, /inside the plugin/],
    [{ ...good, commands: { go: { entry: 'C:/x.mjs' } } }, /inside the plugin/],
    [{ ...good, commands: { go: { entry: 'run.sh' } } }, /\.mjs/],
    [{ ...good, provides: [{ port: 'toaster', name: 'x' }] }, /port/],
    [{ ...good, platforms: ['amiga'] }, /platforms/],
  ];
  for (const [m, re] of cases) assert.match(validatePluginManifest(m).join('|'), re);
  assert.ok(validatePluginManifest(null).length);
});

test('config validation', () => {
  const c = { protocol: 1, org: 'o', repo: 'r', logDir: 'logs', plugins: ['packages'] };
  assert.deepEqual(validateConfig(c), []);
  assert.match(validateConfig({ ...c, logDir: '' }).join(), /logDir/);
  assert.match(validateConfig({ ...c, providers: { toaster: { plugin: 'a', name: 'b' } } }).join(), /unknown port/);
  assert.match(validateConfig({ ...c, providers: { llm: { plugin: 'a' } } }).join(), /needs plugin and name/);
});

test('assertShape catches a missing method and a capability without its methods', () => {
  assert.throws(() => assertShape('notifier', {}), /missing method notify/);
  assert.throws(() => assertShape('workTracker', { listItems() {}, getItem() {}, createItem() {}, updateItem() {}, addComment() {} }, ['atomic-claim']), /needs method claim/);
});
