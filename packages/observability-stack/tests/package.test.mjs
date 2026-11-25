import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { findDirectOutput } from '@shipseat/log/guard';
import { isSafeEntry, validatePluginManifest } from '@shipseat/hub';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'shipseat-plugin.json'), 'utf8'));

test('manifest is valid and lists every command with an existing entry', () => {
  assert.deepEqual(validatePluginManifest(manifest), []);
  assert.deepEqual(Object.keys(manifest.commands).sort(), ['down', 'init', 'render', 'ship', 'smoke', 'up']);
  for (const c of Object.values(manifest.commands)) { assert.ok(isSafeEntry(c.entry)); assert.ok(existsSync(join(root, c.entry)), c.entry); }
  assert.equal(manifest.role, 'reference');
  assert.match(manifest.description, /experimental/);
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(join(root, 'src')), []);
  assert.deepEqual(findDirectOutput(join(root, 'examples')), []);
});

test('no non-ASCII text in the package sources and docs', () => {
  const files = [];
  const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { if (n.name === 'node_modules') continue; const p = join(d, n.name); if (n.isDirectory()) walk(p); else files.push(p); } };
  walk(root);
  for (const f of files) assert.ok(!/[^\x00-\x7f]/.test(readFileSync(f, 'utf8')), f);
});

test('required documentation files exist', () => {
  for (const f of ['README.md', 'docs/operations.md', 'SECURITY-MODEL.md', 'install.mjs', 'examples/demo.mjs']) assert.ok(existsSync(join(root, f)), f);
});

test('install --dry-run changes nothing', () => {
  const r = spawnSync(process.execPath, [join(root, 'install.mjs'), '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /dry run complete/);
  assert.ok(!existsSync(join(root, 'observability.config.json')));
});

test('the example runs end to end and the second pass ships nothing', () => {
  const r = spawnSync(process.execPath, [join(root, 'examples', 'demo.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const result = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.event === 'demo.result');
  assert.equal(result.first, 4);
  assert.equal(result.second, 0);
});
