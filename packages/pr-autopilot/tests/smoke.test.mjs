import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { run } from '../src/main.mjs';
import { memoryLog } from './helpers.mjs';

const root = (p) => fileURLToPath(new URL(p, import.meta.url));

test('example: auto-merge off ends ready-to-merge, auto-merge on merges', async () => {
  const { log, events } = memoryLog();
  const r = await run({ log });
  assert.deepEqual(r.default, { autoMerge: false, phase: 'ready-to-merge', merged: false });
  assert.deepEqual(r.autoMerge, { autoMerge: true, phase: 'merged', merged: true });
  assert.equal(events().at(-1), 'pr-autopilot.example.ok');
});

test('manifest is valid and every command entry exists', () => {
  const m = JSON.parse(readFileSync(root('../shipseat-plugin.json'), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
  assert.deepEqual(Object.keys(m.commands).sort(), ['check', 'example', 'explain', 'status', 'step', 'watch']);
  for (const c of Object.values(m.commands)) assert.ok(existsSync(root(`../${c.entry}`)), c.entry);
});

test('example config is valid', () => {
  const r = spawnSync(process.execPath, [root('../src/cmd/check.mjs'), '--config', root('../examples/pr-autopilot.config.json')], { encoding: 'utf8', cwd: mkdtempSync(join(tmpdir(), 'pr-autopilot-')) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('a command entry runs as a process and exits non-zero on a usage error', () => {
  const r = spawnSync(process.execPath, [root('../src/cmd/step.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /usage: step/);
});

test('install --dry-run lists its changes and writes nothing', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pr-autopilot-install-'));
  const r = spawnSync(process.execPath, [root('../install.mjs'), '--dry-run'], { encoding: 'utf8', cwd });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /install\.config\.plan/);
  assert.equal(existsSync(join(cwd, 'pr-autopilot.config.json')), false);
});

test('install writes a safe starter config once and leaves it alone the second time', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pr-autopilot-install-'));
  const go = () => spawnSync(process.execPath, [root('../install.mjs')], { encoding: 'utf8', cwd });
  assert.equal(go().status, 0);
  const cfg = JSON.parse(readFileSync(join(cwd, 'pr-autopilot.config.json'), 'utf8'));
  assert.equal(cfg.autoMerge, false);
  const second = go();
  assert.equal(second.status, 0);
  assert.match(second.stdout, /config exists, left unchanged/);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(root('../src')), []);
  assert.deepEqual(findDirectOutput(root('../examples')), []);
});
