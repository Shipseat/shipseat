import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createLogger } from '@shipseat/log';
import { parseArgs, checkWorkflowsCommand, branchWatchCommand, planCancelCommand, monitorsCommand } from '../src/cli.mjs';

const pkg = fileURLToPath(new URL('..', import.meta.url));
const ex = (f) => join(pkg, 'examples', f);
const fx = (f) => join(pkg, 'tests', 'fixtures', 'rules', f);
let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'cig-cli-')); });
after(() => rmSync(dir, { recursive: true, force: true }));

const rig = () => {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'cli', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  return { lines, log };
};
const events = (lines) => lines.map((l) => l.event);

test('parseArgs: values, flags, positionals, and errors', () => {
  const r = parseArgs(['dir', '--config', 'c.json', '--execute'], { values: ['config'], flags: ['execute'] });
  assert.deepEqual(r, { positional: ['dir'], values: { config: 'c.json' }, flags: { execute: true } });
  assert.throws(() => parseArgs(['--wat'], {}), /unknown option --wat/);
  assert.throws(() => parseArgs(['--config'], { values: ['config'] }), /--config needs a value/);
});

test('check-workflows: exit 1 with error violations, logging file:line and rule', async () => {
  const { lines, log } = rig();
  const code = await checkWorkflowsCommand([join(pkg, 'examples', 'workflows'), '--config', ex('ci-guardrails.config.json')], { log });
  assert.equal(code, 1);
  const v = lines.filter((l) => l.event === 'workflow.violation');
  assert.equal(v.length, 5);
  assert.ok(v.every((l) => l.level === 'error' && l.rule && l.line && l.file));
  assert.match(v[0].message, /shop-deploy\.yml:\d+ /);
  assert.equal(lines.at(-1).event, 'check-workflows.result');
});

test('check-workflows: exit 0 when clean, and warnings alone do not fail', async () => {
  const clean = mkdtempSync(join(dir, 'clean-'));
  writeFileSync(join(clean, 'ok.yml'), readFileSync(ex('workflows/shop-ci.yml')));
  const { lines, log } = rig();
  assert.equal(await checkWorkflowsCommand([clean], { log }), 0);
  assert.equal(lines.at(-1).errors, 0);

  const cfg = join(dir, 'warn.json');
  writeFileSync(cfg, JSON.stringify({ rules: { 'pinned-actions': { severity: 'warn' }, 'timeout-required': { severity: 'warn' }, 'permissions-required': { severity: 'warn' }, 'no-secrets-in-run': { severity: 'warn' } } }));
  const r2 = rig();
  assert.equal(await checkWorkflowsCommand([join(pkg, 'examples', 'workflows'), '--config', cfg], r2), 0);
  assert.ok(r2.lines.some((l) => l.event === 'workflow.violation' && l.level === 'warn'));
});

test('check-workflows: usage and missing directory errors', async () => {
  await assert.rejects(checkWorkflowsCommand([], rig()), /usage: check-workflows/);
  await assert.rejects(checkWorkflowsCommand([join(dir, 'missing')], rig()), /workflow directory not found/);
});

test('check-workflows: fixture with an unparsed construct fails the run', async () => {
  const d = mkdtempSync(join(dir, 'anchor-'));
  writeFileSync(join(d, 'a.yml'), 'on: push\nx: &a 1\n');
  const { lines, log } = rig();
  assert.equal(await checkWorkflowsCommand([d], { log }), 1);
  assert.equal(lines.find((l) => l.event === 'workflow.violation').rule, 'unparsed');
  assert.ok(existsSync(fx('timeout-pass.yml')));
});

test('branch-watch: runs through a providers module and rejects bad usage', async () => {
  const { lines, log } = rig();
  const code = await branchWatchCommand(['--observation-file', ex('observation-red.json'), '--providers', ex('providers.mjs')], { log });
  assert.equal(code, 0);
  assert.ok(events(lines).includes('branch-watch.alert.opened'));
  await assert.rejects(branchWatchCommand([], rig()), /usage: branch-watch/);
  await assert.rejects(branchWatchCommand(['--observation-file', ex('observation-red.json'), '--providers', join(dir, 'nope.mjs')], rig()), /cannot load providers module/);
  const bad = join(dir, 'providers-bad.mjs');
  writeFileSync(bad, 'export const x = 1;\n');
  await assert.rejects(branchWatchCommand(['--observation-file', ex('observation-red.json'), '--providers', bad], rig()), /must export createProviders/);
  const partial = join(dir, 'providers-partial.mjs');
  writeFileSync(partial, 'export function createProviders() { return {}; }\n');
  await assert.rejects(branchWatchCommand(['--observation-file', ex('observation-red.json'), '--providers', partial], rig()), /did not return workTracker/);
});

test('plan-cancel: prints the plan without executing', async () => {
  const { lines, log } = rig();
  const code = await planCancelCommand(['--runs-file', ex('runs.json'), '--config', ex('ci-guardrails.config.json')], { log });
  assert.equal(code, 0);
  const plan = lines.find((l) => l.event === 'plan-cancel.plan');
  assert.deepEqual(plan.ids, [1, 2]);
  assert.equal(plan.execute, false);
  assert.ok(!events(lines).includes('plan-cancel.cancelled'));
});

test('plan-cancel: --execute calls cancelRun for each, exit 1 if any fails', async () => {
  const { lines, log } = rig();
  assert.equal(await planCancelCommand(['--runs-file', ex('runs.json'), '--execute', '--cancel-module', ex('cancel.mjs')], { log }), 0);
  assert.equal(events(lines).filter((e) => e === 'plan-cancel.cancelled').length, 3);

  const failing = join(dir, 'cancel-fail.mjs');
  writeFileSync(failing, 'export async function cancelRun(id) { if (id === 2) throw new Error("boom"); }\n');
  const r = rig();
  assert.equal(await planCancelCommand(['--runs-file', ex('runs.json'), '--execute', '--cancel-module', failing], r), 1);
  assert.ok(r.lines.some((l) => l.event === 'plan-cancel.cancel.fail' && /run 2: boom/.test(l.message)));
});

test('plan-cancel: usage, missing module, bad runs file', async () => {
  await assert.rejects(planCancelCommand([], rig()), /usage: plan-cancel/);
  await assert.rejects(planCancelCommand(['--runs-file', ex('runs.json'), '--execute'], rig()), /--execute needs --cancel-module/);
  await assert.rejects(planCancelCommand(['--runs-file', join(dir, 'none.json')], rig()), /runs file not found/);
  const obj = join(dir, 'runs-obj.json');
  writeFileSync(obj, '{}');
  await assert.rejects(planCancelCommand(['--runs-file', obj], rig()), /must contain an array/);
  const nocancel = join(dir, 'cancel-none.mjs');
  writeFileSync(nocancel, 'export const x = 1;\n');
  await assert.rejects(planCancelCommand(['--runs-file', ex('runs.json'), '--execute', '--cancel-module', nocancel], rig()), /must export cancelRun/);
});

test('monitors: validate, list, and invalid registry exit 1 naming the file', async () => {
  const a = rig();
  assert.equal(await monitorsCommand(['validate', '--file', ex('monitors.json')], a), 0);
  const b = rig();
  assert.equal(await monitorsCommand(['list', '--file', ex('monitors.json')], b), 0);
  assert.deepEqual(b.lines.filter((l) => l.event === 'monitors.item').map((l) => l.monitor), ['shop-storefront', 'nightly-order-export']);
  const bad = join(dir, 'm-bad.json');
  writeFileSync(bad, JSON.stringify({ monitors: [{ id: 'x', kind: 'http', url: 'https://u:p' + '@x.test/', intervalSeconds: 60, timeoutMs: 1000, owner: 'ops', runbook: 'r.md' }] }));
  const c = rig();
  assert.equal(await monitorsCommand(['probe', '--file', bad], c), 1);
  assert.match(c.lines[0].message, /m-bad\.json: monitors\[0\] \(x\): url must not contain credentials/);
});

test('monitors: usage and missing file', async () => {
  await assert.rejects(monitorsCommand([], rig()), /usage: monitors/);
  await assert.rejects(monitorsCommand(['explode'], rig()), /usage: monitors/);
  await assert.rejects(monitorsCommand(['validate', '--file', join(dir, 'nope.json')], rig()), /monitors file not found/);
});

test('monitors probe: http and heartbeat together, exit codes, heartbeat file from config', async () => {
  const server = http.createServer((req, res) => { res.statusCode = req.url === '/up' ? 200 : 500; res.end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port;
    const hbFile = join(dir, 'beats.json');
    const cfgFile = join(dir, 'probe-config.json');
    writeFileSync(cfgFile, JSON.stringify({ monitors: { heartbeatFile: hbFile } }));
    const reg = join(dir, 'probe-reg.json');
    const mk = (path) => ({ monitors: [
      { id: 'site', kind: 'http', url: `http://127.0.0.1:${port}${path}`, intervalSeconds: 60, timeoutMs: 1000, owner: 'ops', runbook: 'r.md' },
      { id: 'job', kind: 'heartbeat', intervalSeconds: 3600, owner: 'ops', runbook: 'r.md' },
    ] });
    writeFileSync(reg, JSON.stringify(mk('/up')));
    writeFileSync(hbFile, JSON.stringify({ job: new Date().toISOString() }));
    const ok = rig();
    assert.equal(await monitorsCommand(['probe', '--file', reg, '--config', cfgFile], ok), 0);
    assert.deepEqual(events(ok.lines).filter((e) => e.startsWith('probe.')).sort(), ['probe.ok', 'probe.ok']);

    writeFileSync(reg, JSON.stringify(mk('/down')));
    const bad = rig();
    assert.equal(await monitorsCommand(['probe', '--file', reg, '--config', cfgFile], bad), 1);
    assert.ok(bad.lines.some((l) => l.event === 'probe.fail' && l.monitor === 'site'));

    rmSync(hbFile);
    writeFileSync(reg, JSON.stringify(mk('/up')));
    const noBeat = rig();
    assert.equal(await monitorsCommand(['probe', '--file', reg, '--config', cfgFile], noBeat), 1);
    assert.ok(noBeat.lines.some((l) => l.event === 'probe.fail' && /never seen/.test(l.message)));

    writeFileSync(hbFile, '{oops');
    await assert.rejects(monitorsCommand(['probe', '--file', reg, '--config', cfgFile], rig()), /cannot parse heartbeat file/);
  } finally { server.closeAllConnections(); server.close(); }
});

const node = (args, opts = {}) => spawnSync(process.execPath, args, { encoding: 'utf8', cwd: pkg, ...opts });

test('command entry files: exit code and JSON-lines output on stdout', () => {
  const r = node(['src/cmd/check-workflows.mjs', 'examples/workflows']);
  assert.equal(r.status, 1);
  const parsed = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(parsed.every((l) => l.protocol === 1 && l.component === 'ci-guardrails.check-workflows'));
  assert.equal(r.stderr, '');
});

test('command entry files: a usage error logs the failing command and exits 1', () => {
  const r = node(['src/cmd/plan-cancel.mjs']);
  assert.equal(r.status, 1);
  const last = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.equal(last.event, 'plan-cancel.fail');
  assert.match(last.message, /usage: plan-cancel/);
});

test('command entry files write to SHIPSEAT_LOG_DIR when set', () => {
  const logDir = join(dir, 'logs');
  node(['src/cmd/monitors.mjs', 'validate', '--file', 'examples/monitors.json'], { env: { ...process.env, SHIPSEAT_LOG_DIR: logDir } });
  assert.match(readFileSync(join(logDir, 'ci-guardrails.jsonl'), 'utf8'), /monitors\.valid/);
});

test('install.mjs --dry-run changes nothing and a real run in a temp dir is rerunnable', () => {
  const work = mkdtempSync(join(dir, 'install-'));
  const dry = node([join(pkg, 'install.mjs'), '--dry-run'], { cwd: work });
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /install\.config\.plan/);
  assert.ok(!existsSync(join(work, 'ci-guardrails.config.json')));
  assert.equal(node([join(pkg, 'install.mjs')], { cwd: work }).status, 0);
  assert.ok(existsSync(join(work, 'ci-guardrails.config.json')));
  const again = node([join(pkg, 'install.mjs')], { cwd: work });
  assert.equal(again.status, 0);
  assert.match(again.stdout, /config exists, left unchanged/);
});
