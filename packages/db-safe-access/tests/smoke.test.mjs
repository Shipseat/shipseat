import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { findDirectOutput } from '@shipseat/log/guard';
import { validatePluginManifest } from '@shipseat/hub';
import { run } from '../src/main.mjs';

test('example runs the whole hand-off and logs start/ok', async () => {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'db-safe-access', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const doc = await run({ log });
  assert.deepEqual(doc.results.map((r) => [r.id, r.ok]), [['open-orders', true], ['recent-orders', true]]);
  assert.deepEqual(doc.results[0].rows, [{ count: 4 }]);
  assert.equal(doc.results[1].truncated, true);
  const events = lines.map((l) => l.event);
  assert.equal(events[0], 'db-safe-access.example.start');
  assert.equal(events.at(-1), 'db-safe-access.example.ok');
  assert.equal(events.filter((e) => e === 'query.allow').length, 2);
});

test('manifest is valid and every command entry exists', () => {
  const m = JSON.parse(readFileSync(new URL('../shipseat-plugin.json', import.meta.url), 'utf8'));
  assert.deepEqual(validatePluginManifest(m), []);
  for (const c of Object.values(m.commands)) assert.ok(readFileSync(new URL(`../${c.entry}`, import.meta.url)));
});

test('no direct console output', () => {
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('../src', import.meta.url))), []);
  assert.deepEqual(findDirectOutput(fileURLToPath(new URL('..', import.meta.url)), { exts: ['.mjs'] }).filter((h) => h.file.endsWith('install.mjs')), []);
});

test('package files are plain ASCII (no non-English text)', () => {
  const bad = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if ([".mjs", ".md", ".json"].includes(extname(p)) && /\P{ASCII}/u.test(readFileSync(p, "utf8"))) bad.push(p);
    }
  };
  walk(fileURLToPath(new URL('..', import.meta.url)));
  assert.deepEqual(bad, []);
});
