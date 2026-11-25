import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { run } from '../src/main.mjs';
import { capture, tempDir } from './helpers.mjs';

const pkg = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

test('example runs the shop scenes, reports the uncovered feature, and logs start/ok', async () => {
  const { log, lines } = capture();
  const out = await run({ log });
  assert.equal(out.ok, true);
  assert.equal(out.summary.passed, 5);
  assert.deepEqual(out.coverage, { covered: 5, total: 6 });
  assert.equal(lines[0].event, 'e2e-demo.example.start');
  assert.equal(lines.at(-1).event, 'e2e-demo.example.ok');
  assert.ok(lines.some((l) => l.event === 'e2e-demo.coverage.uncovered' && l.feature === 'products.detail'));
});

test('manifest is valid and every command entry exists', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
  assert.deepEqual(Object.keys(m.commands), ['init', 'list', 'validate', 'run', 'coverage', 'example']);
  for (const c of Object.values(m.commands)) assert.ok(existsSync(pkg(c.entry)), c.entry);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(pkg('src')), []);
  assert.deepEqual(findDirectOutput(pkg('examples')), []);
  assert.deepEqual(findDirectOutput(pkg('tests')), []);
  assert.deepEqual(findDirectOutput(pkg('.'), { allow: ['/tests/smoke.test.mjs'] }), []);
});

test('install --dry-run lists its changes and writes nothing', () => {
  const cwd = tempDir();
  const r = spawnSync(process.execPath, [pkg('install.mjs'), '--dry-run'], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /e2e-demo\.init\.plan/);
  assert.match(r.stdout, /dry run complete/);
  assert.equal(existsSync(`${cwd}/coverage.json`), false);
});

test('the command files run as programs: init writes starter files and a rerun leaves them', () => {
  const cwd = tempDir();
  const init = () => spawnSync(process.execPath, [pkg('src/bin/init.mjs')], { cwd, encoding: 'utf8' });
  const first = init();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /e2e-demo\.init\.created/);
  const second = init();
  assert.equal(second.status, 0);
  assert.match(second.stdout, /nothing to do/);
});
