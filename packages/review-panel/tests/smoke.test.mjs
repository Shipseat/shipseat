import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { run } from '../src/main.mjs';
import { capture } from './helpers.mjs';

test('example approves and posts, then rejects the same review as stale after the head moves', async () => {
  const { log, lines } = capture();
  assert.deepEqual(await run({ log }), { decision: 'approve', posted: true, staleOnMovedHead: true });
  assert.equal(lines[0].event, 'review-panel.example.start');
  assert.equal(lines.at(-1).event, 'review-panel.example.ok');
});

test('manifest is valid and every command entry exists', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
  assert.deepEqual(Object.keys(m.commands).sort(), ['check', 'example', 'review', 'rules', 'submit']);
  for (const c of Object.values(m.commands)) assert.ok(readFileSync(new URL(`../${c.entry}`, import.meta.url)).length > 0);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../src', import.meta.url))), []);
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../examples', import.meta.url))), []);
});
