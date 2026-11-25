import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_ENV, validateConfig } from '../src/config.mjs';
import { init } from '../src/init.mjs';
import { collectLogger, workspace } from './helpers.mjs';

test('init writes a valid config and an .env.example with names and placeholders only', async () => {
  const { dir } = workspace();
  const r = await init({ dir, log: collectLogger().log });
  assert.deepEqual(r.created.sort(), ['.env.example', 'observability.config.json']);
  assert.deepEqual(validateConfig(JSON.parse(readFileSync(join(dir, 'observability.config.json'), 'utf8'))), []);
  const assigns = readFileSync(join(dir, '.env.example'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(assigns.map((l) => l.split('=')[0]), REQUIRED_ENV);
  for (const l of assigns) assert.match(l.slice(l.indexOf('=') + 1), /^<[a-z0-9-]+>$/, l);
});

test('init rerun leaves existing files alone and says so', async () => {
  const { dir } = workspace();
  await init({ dir, log: collectLogger().log });
  writeFileSync(join(dir, 'observability.config.json'), '{"edited":true}\n');
  const c = collectLogger();
  const r = await init({ dir, log: c.log });
  assert.deepEqual(r.created, []);
  assert.equal(r.kept.length, 2);
  assert.equal(readFileSync(join(dir, 'observability.config.json'), 'utf8'), '{"edited":true}\n');
  assert.ok(c.events().includes('init.nothing'));
});
