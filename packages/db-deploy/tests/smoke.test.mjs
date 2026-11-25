import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { readFileSync } from 'node:fs';
import { checkFiles, loadConfig, run } from '../src/main.mjs';

test('example runs: first apply does the work, second applies nothing', async () => {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'db-deploy', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const r = await run({ log });
  assert.equal(r.ok, true);
  assert.equal(r.firstApplied, 10);
  assert.equal(r.secondApplied, 0);
  assert.equal(lines[0].event, 'db-deploy.example.start');
  assert.equal(lines.at(-1).event, 'db-deploy.example.ok');
});

test('the shop example config loads and its files pass check', () => {
  const config = loadConfig(fileURLToPath(new URL('../examples/shop/db-deploy.config.json', import.meta.url)));
  assert.deepEqual(checkFiles(config), []);
});

test('manifest is valid and every command entry exists', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
  for (const c of Object.values(m.commands)) readFileSync(new URL(`../${c.entry}`, import.meta.url));
  assert.deepEqual(Object.keys(m.commands).sort(), ['apply', 'check', 'example', 'plan', 'verify']);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../src', import.meta.url))), []);
});
