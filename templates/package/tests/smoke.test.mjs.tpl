import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { readFileSync } from 'node:fs';
import { run } from '../src/main.mjs';

test('example runs and logs start/ok', async () => {
  const lines = [];
  const log = createLogger({ repo: 't', component: '{{name}}', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  assert.deepEqual(await run({ log }), { ok: true });
  assert.deepEqual(lines.map((l) => l.event), ['{{name}}.example.start', '{{name}}.hello', '{{name}}.example.ok']);
});

test('manifest is valid', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../src', import.meta.url))), []);
});
