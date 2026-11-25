import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createLogger } from '@shipseat/log';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { run } from '../examples/example.mjs';
import * as api from '../src/main.mjs';
import { spawnCli } from './helpers.mjs';

test('example runs, blocks the dangerous commands and reaches the push-block limit', () => {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'dev-guards', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const out = run({ log });
  assert.deepEqual(out.verdicts, [true, false, true, false, true, false, false]);
  assert.equal(out.failures, 3);
  assert.equal(lines.filter((l) => l.event === 'example.block').length, 4);
});

test('manifest is valid and every command entry exists', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
  assert.deepEqual(Object.keys(m.commands).sort(), ['check', 'install', 'mcp-config', 'uninstall']);
  for (const c of Object.values(m.commands)) assert.doesNotThrow(() => readFileSync(new URL(`../${c.entry}`, import.meta.url)), c.entry);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../src', import.meta.url))), []);
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../hooks', import.meta.url))), []);
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../examples', import.meta.url))), []);
});

test('public API exposes the documented functions', () => {
  for (const name of ['evaluateGitCommand', 'splitCommands', 'loadConfig', 'runHook', 'planMcp', 'planInstall', 'planUninstall']) assert.equal(typeof api[name], 'function', name);
});

test('check command: exit 2 and rule for a blocked command, 0 for an allowed one, 1 for no command', () => {
  const blocked = spawnCli('src/cli/check.mjs', ['git reset --hard']);
  assert.equal(blocked.status, 2);
  assert.equal(blocked.lines.find((l) => l.event === 'check.block').rule, 'reset-hard');
  assert.equal(spawnCli('src/cli/check.mjs', ['git', 'status']).status, 0);
  const none = spawnCli('src/cli/check.mjs', []);
  assert.equal(none.status, 1);
  assert.ok(none.lines.some((l) => l.event === 'check.fail'));
  assert.equal(spawnCli('src/cli/check.mjs', ['--bogus', 'x']).status, 1);
  assert.equal(spawnCli('src/cli/check.mjs', ['--branch', 'main', 'git push --force']).status, 2);
});
