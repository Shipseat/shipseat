import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createLogger } from '@shipseat/log';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { run } from '../src/main.mjs';

test('example runs every guardrail and logs start/ok', async () => {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'ci-guardrails', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const result = await run({ log });
  assert.equal(result.ok, true);
  assert.equal(result.violations, 5);
  assert.deepEqual(result.alarm, ['open-alert']);
  assert.equal(result.replay, 0);
  assert.deepEqual(result.recovery, ['close-alert']);
  assert.deepEqual(result.cancel, [1, 2]);
  assert.equal(lines[0].event, 'ci-guardrails.example.start');
  assert.equal(lines.at(-1).event, 'ci-guardrails.example.ok');
});

test('example is rerunnable with the same result', async () => {
  const log = createLogger({ repo: 't', component: 'ci-guardrails', stream: null });
  assert.deepEqual(await run({ log }), await run({ log }));
});

test('manifest is valid', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../src', import.meta.url))), []);
});
