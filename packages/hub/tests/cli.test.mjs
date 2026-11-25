import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.mjs';
import { findDirectOutput } from '@shipseat/log/guard';

function workspace({ entry = "import { appendFileSync } from 'node:fs';\nappendFileSync(process.env.OUT, process.env.SHIPSEAT_RUN_ID);\n", providers } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shipseat-'));
  const plug = join(dir, 'plugins', 'demo');
  mkdirSync(join(plug, 'src'), { recursive: true });
  writeFileSync(join(plug, 'shipseat-plugin.json'), JSON.stringify({
    protocol: 1, name: 'demo', version: '0.0.1', role: 'reference', description: 'x',
    commands: { go: { entry: 'src/go.mjs' } }, provides: [{ port: 'notifier', name: 'memory' }],
  }));
  writeFileSync(join(plug, 'src', 'go.mjs'), entry);
  const config = join(dir, 'shipseat.config.json');
  writeFileSync(config, JSON.stringify({ protocol: 1, org: 'o', repo: 'demo-repo', logDir: 'logs', plugins: ['plugins'], providers }));
  return { dir, config };
}
const capture = () => { const lines = []; return { lines, write: (s) => lines.push(JSON.parse(s)) }; };

test('list, doctor: ok path', async () => {
  const { config } = workspace({ providers: { notifier: { plugin: 'demo', name: 'memory' } } });
  const s = capture();
  assert.equal(await main(['--config', config, 'list'], { stream: s }), 0);
  assert.equal(s.lines[0].event, 'plugin.found');
  assert.equal(await main(['--config', config, 'doctor'], { stream: s }), 0);
  assert.equal(s.lines.at(-1).event, 'doctor.summary');
});

test('doctor fails when a selected provider is not provided', async () => {
  const { config } = workspace({ providers: { notifier: { plugin: 'demo', name: 'other' } } });
  const s = capture();
  assert.equal(await main(['--config', config, 'doctor'], { stream: s }), 1);
  assert.ok(s.lines.some((l) => l.event === 'doctor.provider' && l.level === 'error'));
});

test('run: spawns the plugin, logs start/ok, status shows it; failing run exits 1 and status flags it', async () => {
  const w = workspace();
  const out = join(w.dir, 'out.txt');
  const s = capture();
  assert.equal(await main(['--config', w.config, 'run', 'demo', 'go'], { stream: s, env: { ...process.env, SHIPSEAT_PASS_OUT: out } }), 0);
  assert.deepEqual(s.lines.filter((l) => l.event.startsWith('run.')).map((l) => l.event), ['run.start', 'run.ok']);
  assert.equal(readFileSync(out, 'utf8'), s.lines[0].runId, 'plugin receives the run id');

  const s2 = capture();
  assert.equal(await main(['--config', w.config, 'status'], { stream: s2 }), 0);
  assert.equal(s2.lines.find((l) => l.event === 'status.row').lastEvent, 'run.ok');

  const bad = workspace({ entry: 'process.exitCode = 3;\n' });
  const s3 = capture();
  assert.equal(await main(['--config', bad.config, 'run', 'demo', 'go'], { stream: s3 }), 1);
  assert.ok(s3.lines.some((l) => l.event === 'run.fail' && /exit code 3/.test(l.message)));
  assert.equal(await main(['--config', bad.config, 'status'], { stream: capture() }), 1);
});

test('unknown command and bad config are errors, not crashes', async () => {
  const s = capture();
  assert.equal(await main(['nope'], { stream: s }), 2);
  assert.equal(await main(['--config', join(tmpdir(), 'missing-config.json'), 'list'], { stream: s }), 1);
  assert.equal(s.lines.at(-1).event, 'config.invalid');
});

test('hub source never prints directly', () => {
  const dir = fileURLToPath(new URL('../', import.meta.url));
  assert.deepEqual(findDirectOutput(dir, { allow: ['tests/cli.test.mjs'] }), []);
});

test('plugins do not inherit ambient secrets; only PATH-like vars and SHIPSEAT_PASS_* reach them', async () => {
  const w = workspace({ entry: "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.OUT, JSON.stringify({ leak: process.env.AMBIENT_SECRET ?? null, passed: process.env.OUT ?? null }));\n" });
  const out = join(w.dir, 'env.json');
  const env = { ...process.env, AMBIENT_SECRET: 'shh', SHIPSEAT_PASS_OUT: out };
  assert.equal(await main(['--config', w.config, 'run', 'demo', 'go'], { stream: capture(), env }), 0);
  const seen = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(seen.leak, null);
  assert.equal(seen.passed, out);
});

test('an entry that is a symlink out of the plugin directory is refused', async (t) => {
  const { symlinkSync } = await import('node:fs');
  const w = workspace();
  const outside = join(w.dir, 'outside.mjs');
  writeFileSync(outside, 'process.exitCode = 0;\n');
  const link = join(w.dir, 'plugins', 'demo', 'src', 'evil.mjs');
  try { symlinkSync(outside, link); } catch { t.skip('symlinks not permitted on this machine'); return; }
  writeFileSync(join(w.dir, 'plugins', 'demo', 'shipseat-plugin.json'), JSON.stringify({
    protocol: 1, name: 'demo', version: '0.0.1', role: 'reference', description: 'x', commands: { go: { entry: 'src/evil.mjs' } },
  }));
  const s = capture();
  assert.equal(await main(['--config', w.config, 'run', 'demo', 'go'], { stream: s }), 1);
  assert.ok(s.lines.some((l) => l.event === 'run.fail' && /outside the plugin/.test(l.message)));
});

test('doctor fails when the selected provider lacks a capability a plugin requires', async () => {
  const { dir } = workspace();
  writeFileSync(join(dir, 'plugins', 'demo', 'shipseat-plugin.json'), JSON.stringify({
    protocol: 1, name: 'demo', version: '0.0.1', role: 'reference', description: 'x', commands: { go: { entry: 'src/go.mjs' } },
    provides: [{ port: 'notifier', name: 'memory', capabilities: [] }], requires: [{ port: 'notifier', capabilities: ['threads'] }],
  }));
  const config = join(dir, 'shipseat.config.json');
  writeFileSync(config, JSON.stringify({ protocol: 1, org: 'o', repo: 'r', logDir: 'logs', plugins: ['plugins'], providers: { notifier: { plugin: 'demo', name: 'memory' } } }));
  const s = capture();
  assert.equal(await main(['--config', config, 'doctor'], { stream: s }), 1);
  assert.ok(s.lines.some((l) => l.event === 'doctor.provider' && /threads/.test(l.message)));
});

test('plugins receive the variables their manifest and the org config name, in the caller folder', async () => {
  const w = workspace({ entry: "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.OUT, JSON.stringify({ cwd: process.cwd(), declared: process.env.DECLARED ?? null, configured: process.env.CONFIGURED ?? null, other: process.env.OTHER_PLUGIN_VAR ?? null, allowed: process.env.SHIPSEAT_ENV }));\n" });
  const manifest = join(w.dir, 'plugins', 'demo', 'shipseat-plugin.json');
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), env: ['DECLARED'] }));
  writeFileSync(w.config, JSON.stringify({ protocol: 1, org: 'o', repo: 'r', logDir: 'logs', plugins: ['plugins'], env: { demo: ['CONFIGURED'], other: ['OTHER_PLUGIN_VAR'] } }));
  const out = join(w.dir, 'env.json');
  const env = { ...process.env, DECLARED: 'd', CONFIGURED: 'c', OTHER_PLUGIN_VAR: 'x', SHIPSEAT_PASS_OUT: out };
  const sub = join(w.dir, 'work', 'here');
  mkdirSync(sub, { recursive: true });
  assert.equal(await main(['run', 'demo', 'go'], { stream: capture(), env, cwd: sub }), 0, 'config found in a parent of the caller folder');
  const seen = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(realpathSync(seen.cwd), realpathSync(sub), 'plugin runs in the caller folder, not the plugin folder');
  assert.equal(seen.declared, 'd');
  assert.equal(seen.configured, 'c');
  assert.equal(seen.other, null, 'env listed for another plugin does not leak');
  assert.deepEqual(seen.allowed.split(','), ['CONFIGURED', 'DECLARED', 'OUT']);
});

test('config env must be variable names, never SHIPSEAT_*', async () => {
  const w = workspace();
  writeFileSync(w.config, JSON.stringify({ protocol: 1, org: 'o', repo: 'r', logDir: 'logs', plugins: ['plugins'], env: { demo: ['SHIPSEAT_RUN_ID', 'bad name'] } }));
  assert.equal(await main(['--config', w.config, 'list'], { stream: capture() }), 1);
});

// db-safe-access end to end under `shipseat run`: the kill switch must never fail open.
const DSA = fileURLToPath(new URL('../../db-safe-access/', import.meta.url));
function dsaWorkspace(dsaConfig, orgEnv) {
  const dir = mkdtempSync(join(tmpdir(), 'shipseat-dsa-'));
  mkdirSync(join(dir, 'checks'));
  writeFileSync(join(dir, 'checks', 'shop-health.json'), readFileSync(join(DSA, 'examples', 'checks', 'shop-health.json')));
  writeFileSync(join(dir, 'db-safe-access.config.json'), JSON.stringify(dsaConfig));
  writeFileSync(join(dir, 'shipseat.config.json'), JSON.stringify({ protocol: 1, org: 'o', repo: 'r', logDir: 'logs', plugins: [DSA], ...(orgEnv && { env: orgEnv }) }));
  const run = (env) => main(['run', 'db-safe-access', 'run-checks', '--', 'checks/shop-health.json'], { stream: capture(), env: { ...process.env, DB_SAFE_ACCESS_KILL: undefined, MY_KILL: undefined, ...env }, cwd: dir });
  return { dir, run };
}

test('db-safe-access: DB_SAFE_ACCESS_KILL=1 set by the caller refuses queries under shipseat run', async () => {
  const w = dsaWorkspace({});
  assert.equal(await w.run({}), 0, 'runs without the kill switch, with checks/ and results/ in the caller folder');
  assert.equal(readdirSync(join(w.dir, 'results')).length, 1);
  assert.equal(await w.run({ DB_SAFE_ACCESS_KILL: '1' }), 1);
  assert.equal(readdirSync(join(w.dir, 'results')).length, 1, 'no results written while killed');
});

test('db-safe-access: a custom killSwitchEnv the hub does not pass refuses (fails closed)', async () => {
  const closed = dsaWorkspace({ killSwitchEnv: 'MY_KILL' });
  assert.equal(await closed.run({}), 1, 'MY_KILL could not reach the plugin, so it refuses');
  const open = dsaWorkspace({ killSwitchEnv: 'MY_KILL' }, { 'db-safe-access': ['MY_KILL'] });
  assert.equal(await open.run({}), 0);
  assert.equal(await open.run({ MY_KILL: '1' }), 1);
});
