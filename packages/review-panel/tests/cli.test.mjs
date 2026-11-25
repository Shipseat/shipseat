import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseArgs, reviewCommand, submitCommand, rulesCommand, checkCommand, cliMain, EXIT } from '../src/cli.mjs';
import { capture } from './helpers.mjs';

const ex = (f) => fileURLToPath(new URL(`../examples/${f}`, import.meta.url));
const base = ['--change', ex('change.json'), '--diff-file', ex('change.diff'), '--providers', ex('providers.mjs'), '--config', ex('review-panel.config.json')];
const withTmp = async (fn) => { const dir = mkdtempSync(join(tmpdir(), 'rp-cli-')); try { return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); } };

test('parseArgs: values, flags, unknown options and missing values', () => {
  assert.deepEqual(parseArgs(['x', '--a', '1', '--f'], { values: ['a'], flags: ['f'] }), { positional: ['x'], values: { a: '1' }, flags: { f: true } });
  assert.throws(() => parseArgs(['--zzz']), /unknown option --zzz/);
  assert.throws(() => parseArgs(['--a'], { values: ['a'] }), /--a needs a value/);
});

test('review: approve exits 0 and prints the decision', async () => {
  const { log, lines } = capture();
  assert.equal(await reviewCommand(base, { log }), EXIT.approve);
  const out = lines.find((l) => l.event === 'review.result');
  assert.equal(out.decision, 'approve');
  assert.deepEqual(out.reviewers.map((r) => r.id), ['alpha', 'beta']);
});

test('review: --base takes the diff from the sourceControl provider', async () => {
  const { log } = capture();
  const argv = ['--change', ex('change.json'), '--base', 'main', '--providers', ex('providers.mjs'), '--config', ex('review-panel.config.json')];
  assert.equal(await reviewCommand(argv, { log }), EXIT.approve);
});

test('review: block and needs-human exit codes', async () => {
  await withTmp(async (dir) => {
    const cfg = (extra) => { const f = join(dir, 'c.json'); writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(ex('review-panel.config.json'), 'utf8')), ...extra })); return f; };
    const argv = (config) => base.map((a) => (a === ex('review-panel.config.json') ? config : a));
    assert.equal(await reviewCommand(argv(cfg({ maxDiffBytes: 10 })), { log: capture().log }), EXIT['needs-human']);
    const blocking = join(dir, 'p.mjs');
    writeFileSync(blocking, "export const createProviders = () => ({ llm: { alpha: { complete: async () => ({ output: { verdict: 'request-changes', summary: 's', findings: [] } }) }, beta: { complete: async () => { throw new Error('down'); } } } });\n");
    assert.equal(await reviewCommand(argv(cfg({})).map((a) => (a === ex('providers.mjs') ? blocking : a)), { log: capture().log }), EXIT.block);
  });
});

test('review: missing options, files and bad content are errors that name the thing', async () => {
  const { log } = capture();
  await assert.rejects(reviewCommand([], { log }), /--change <json file> and --providers <module> are required/);
  await assert.rejects(reviewCommand(['--change', ex('change.json'), '--providers', ex('providers.mjs'), '--config', ex('review-panel.config.json')], { log }), /give --diff-file/);
  await assert.rejects(reviewCommand(base.map((a) => (a === ex('change.json') ? 'missing.json' : a)), { log }), /cannot read change file missing\.json/);
  await assert.rejects(reviewCommand(base.map((a) => (a === ex('providers.mjs') ? 'missing.mjs' : a)), { log }), /cannot load providers module missing\.mjs/);
  await withTmp(async (dir) => {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{');
    await assert.rejects(reviewCommand(base.map((a) => (a === ex('change.json') ? bad : a)), { log }), /bad\.json is not valid JSON/);
    writeFileSync(bad, '{"id":"1"}');
    await assert.rejects(reviewCommand(base.map((a) => (a === ex('change.json') ? bad : a)), { log }), /bad\.json: headSha/);
    const noExport = join(dir, 'p.mjs');
    writeFileSync(noExport, 'export const x = 1;\n');
    await assert.rejects(reviewCommand(base.map((a) => (a === ex('providers.mjs') ? noExport : a)), { log }), /must export createProviders/);
  });
});

test('submit: posts and exits 0; --dry-run posts nothing', async () => {
  const { log, lines } = capture();
  assert.equal(await submitCommand(base, { log }), 0);
  assert.equal(lines.find((l) => l.event === 'submit.result').posted, true);
  const dry = capture();
  assert.equal(await submitCommand([...base, '--dry-run'], { log: dry.log }), 0);
  assert.equal(dry.lines.find((l) => l.event === 'submit.result').posted, false);
  assert.ok(dry.lines.some((l) => l.event === 'submit.dry-run'));
});

test('submit: a head that moved exits 4 and posts nothing', async () => {
  await withTmp(async (dir) => {
    const moved = join(dir, 'change.json');
    writeFileSync(moved, JSON.stringify({ id: '1', headSha: 'c000009', title: 'Old review' }));
    const { log, lines } = capture();
    assert.equal(await submitCommand(base.map((a) => (a === ex('change.json') ? moved : a)), { log }), EXIT.stale);
    assert.ok(lines.some((l) => l.event === 'submit.stale'));
    assert.ok(!lines.some((l) => l.event === 'submit.result'));
  });
});

test('rules lists every rule', async () => {
  const { log, lines } = capture();
  assert.equal(await rulesCommand([], { log }), 0);
  assert.deepEqual(lines.map((l) => l.rule), ['unanimous', 'majority', 'any-block', 'quorum', 'weighted']);
});

test('check: ok with the example, and without providers it says so', async () => {
  const withP = capture();
  assert.equal(await checkCommand(['--config', ex('review-panel.config.json'), '--providers', ex('providers.mjs')], { log: withP.log }), 0);
  assert.ok(withP.lines.some((l) => l.event === 'check.ok'));
  const without = capture();
  assert.equal(await checkCommand(['--config', ex('review-panel.config.json')], { log: without.log }), 0);
  assert.ok(without.lines.some((l) => l.event === 'check.providers.skipped'));
});

test('check: unknown provider, wrong shape, no reviewers, bad prompt file', async () => {
  await withTmp(async (dir) => {
    const providers = join(dir, 'p.mjs');
    writeFileSync(providers, 'export const createProviders = () => ({ llm: { alpha: {} } });\n');
    const { log, lines } = capture();
    assert.equal(await checkCommand(['--config', ex('review-panel.config.json'), '--providers', providers], { log }), EXIT.error);
    const errs = lines.filter((l) => l.event === 'check.invalid').map((l) => l.message);
    assert.ok(errs.some((e) => /reviewer alpha: provider alpha: llm: missing method complete/.test(e)));
    assert.ok(errs.some((e) => /reviewer beta: provider beta: no such provider/.test(e)));
    const prompt = join(dir, 'prompt.md');
    writeFileSync(prompt, 'no placeholders');
    const cfg = join(dir, 'c.json');
    writeFileSync(cfg, JSON.stringify({ promptFile: prompt }));
    const second = capture();
    assert.equal(await checkCommand(['--config', cfg], { log: second.log }), EXIT.error);
    const text = second.lines.map((l) => l.message).join('\n');
    assert.match(text, /no reviewers configured/);
    assert.match(text, /must contain \{\{diff\}\}/);
  });
});

test('check: an invalid config is an error naming the key', async () => {
  await withTmp(async (dir) => {
    const cfg = join(dir, 'c.json');
    writeFileSync(cfg, JSON.stringify({ rule: 'best', surprise: true }));
    await assert.rejects(checkCommand(['--config', cfg], { log: capture().log }), /unknown key surprise.*rule must be one of|rule must be one of.*unknown key surprise/);
  });
});

test('cliMain sets the exit code and logs failures to the log directory', async () => {
  await withTmp(async (dir) => {
    const before = process.exitCode;
    try {
      await cliMain('rules', [], { SHIPSEAT_REPO: 'shop', SHIPSEAT_LOG_DIR: dir });
      assert.equal(process.exitCode, 0);
      await cliMain('review', [], { SHIPSEAT_LOG_DIR: dir });
      assert.equal(process.exitCode, EXIT.error);
      const lines = readFileSync(join(dir, 'review-panel.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.ok(lines.some((l) => l.event === 'review.fail' && l.repo === 'shipseat'));
      assert.ok(lines.some((l) => l.repo === 'shop'));
    } finally { process.exitCode = before; }
  });
});

test('command files run as separate processes', async () => {
  const entry = (n) => fileURLToPath(new URL(`../src/cmd/${n}.mjs`, import.meta.url));
  const rules = spawnSync(process.execPath, [entry('rules')], { encoding: 'utf8' });
  assert.equal(rules.status, 0);
  assert.equal(rules.stdout.trim().split('\n').length, 5);
  const bad = spawnSync(process.execPath, [entry('review')], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /--change <json file> and --providers <module> are required/);
});

test('install --dry-run changes nothing; a real run writes the config once', async () => {
  const install = fileURLToPath(new URL('../install.mjs', import.meta.url));
  await withTmp(async (dir) => {
    const go = (...args) => spawnSync(process.execPath, [install, ...args], { cwd: dir, encoding: 'utf8' });
    const dry = go('--dry-run');
    assert.equal(dry.status, 0);
    assert.match(dry.stdout, /install\.config\.plan/);
    assert.ok(!existsSync(join(dir, 'review-panel.config.json')));
    assert.equal(go().status, 0);
    const first = readFileSync(join(dir, 'review-panel.config.json'), 'utf8');
    const again = go();
    assert.equal(again.status, 0);
    assert.match(again.stdout, /config exists, left unchanged/);
    assert.equal(readFileSync(join(dir, 'review-panel.config.json'), 'utf8'), first);
  });
});
