import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { readFileSync, existsSync } from 'node:fs';
import { run } from '../src/main.mjs';

test('example runs the full scenario and logs start/ok', async () => {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'runner-pool', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const out = await run({ log });
  assert.deepEqual(out, { ok: true, scaleUp: ['provision'], repeat: [], drain: ['drain', 'drain'], destroy: ['destroy', 'destroy'], runnersLeft: 0 });
  assert.equal(lines[0].event, 'runner-pool.example.start');
  assert.equal(lines.at(-1).event, 'runner-pool.example.ok');
});

test('manifest is valid and names a real entry file for every command', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
  assert.deepEqual(Object.keys(m.commands).sort(), ['apply', 'check', 'drain', 'example', 'plan', 'status']);
  for (const c of Object.values(m.commands)) assert.ok(existsSync(fileURLToPath(new URL(`../${c.entry}`, import.meta.url))), c.entry);
  assert.ok(m.requires.some((r) => r.port === 'compute'));
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../src', import.meta.url))), []);
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../examples', import.meta.url))), []);
});
