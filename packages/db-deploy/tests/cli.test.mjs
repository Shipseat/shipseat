import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../src/cli.mjs';
import { capture, makeTree } from './helpers.mjs';

const files = { 'shop/schema/001_a.sql': 'SELECT a;', 'shop/schema/002_b.sql': 'SELECT b;' };

function setup(overrides = {}) {
  const t = makeTree(files);
  const cfgFile = join(t.dir, 'db-deploy.config.json');
  writeFileSync(cfgFile, JSON.stringify({ root: 'db', engine: 'pg', catalogs: ['shop'], engineOptions: { stateFile: join(t.dir, 'state.json') }, ...overrides }));
  return { ...t, cfgFile, ...capture() };
}

test('check exits 0 on a clean tree and 1 with every violation logged', async () => {
  const s = setup();
  try {
    assert.equal(await runCommand('check', ['--config', s.cfgFile], s.log), 0);
    s.write('shop/schema/004_gap.sql', 'SELECT 4;');
    s.lines.length = 0;
    assert.equal(await runCommand('check', ['--config', s.cfgFile], s.log), 1);
    assert.ok(s.lines.some((l) => l.event === 'db-deploy.violation' && /gap: no file number 3/.test(l.message)));
  } finally { s.cleanup(); }
});

test('plan, apply, apply again (state kept in a file), verify, then an edit fails verify', async () => {
  const s = setup();
  const args = ['--config', s.cfgFile, '--env', 'dev'];
  try {
    assert.equal(await runCommand('plan', args, s.log), 0);
    assert.equal(await runCommand('apply', args, s.log), 0);
    s.lines.length = 0;
    assert.equal(await runCommand('apply', args, s.log), 0);
    assert.match(s.lines.find((l) => l.event === 'db-deploy.summary').message, /0 files applied/);
    assert.equal(await runCommand('verify', args, s.log), 0);
    s.write('shop/schema/001_a.sql', 'SELECT edited;');
    assert.equal(await runCommand('verify', args, s.log), 1);
    assert.equal(await runCommand('apply', args, s.log), 1);
  } finally { s.cleanup(); }
});

test('flags: --catalog, --include and --allow-missing are accepted', async () => {
  const s = setup();
  try {
    assert.equal(await runCommand('apply', ['--config', s.cfgFile, '--env', 'dev', '--catalog', 'shop', '--include', 'maintenance,schema', '--allow-missing'], s.log), 0);
  } finally { s.cleanup(); }
});

test('missing --env, unknown flag, unknown command and unreadable config exit 1 with a named reason', async () => {
  const s = setup();
  try {
    assert.equal(await runCommand('apply', ['--config', s.cfgFile], s.log), 1);
    assert.match(s.lines.at(-1).message, /--env is required/);
    assert.equal(await runCommand('apply', ['--config', s.cfgFile, '--bogus'], s.log), 1);
    assert.equal(await runCommand('frobnicate', [], s.log), 1);
    assert.match(s.lines.at(-1).message, /unknown command frobnicate/);
    assert.equal(await runCommand('check', ['--config', join(s.dir, 'nope.json')], s.log), 1);
    assert.match(s.lines.at(-1).message, /nope\.json/);
  } finally { s.cleanup(); }
});

test('--engine-module loads createEngine(config) from a module', async () => {
  const s = setup();
  try {
    const mod = join(s.dir, 'engine.mjs');
    writeFileSync(mod, "import { createEngine as mem } from '" + new URL('../src/engines/memory.mjs', import.meta.url).href + "';\nexport const createEngine = (c) => mem({ ...c, engineOptions: {} });\n");
    assert.equal(await runCommand('apply', ['--config', s.cfgFile, '--env', 'dev', '--engine-module', mod], s.log), 0);
    assert.equal(await runCommand('apply', ['--config', s.cfgFile, '--env', 'dev', '--engine-module', mod], s.log), 0);
    const bad = join(s.dir, 'bad.mjs');
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(bad, 'export const nothing = 1;\n');
    assert.equal(await runCommand('apply', ['--config', s.cfgFile, '--env', 'dev', '--engine-module', bad], s.log), 1);
    assert.match(s.lines.at(-1).message, /must export createEngine/);
  } finally { s.cleanup(); }
});
