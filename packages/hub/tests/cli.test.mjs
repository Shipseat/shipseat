import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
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
