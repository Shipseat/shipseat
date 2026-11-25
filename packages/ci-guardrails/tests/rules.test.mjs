import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from '../src/config.mjs';
import { checkWorkflowText, checkWorkflows } from '../src/rules.mjs';

const fixture = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/rules/${name}`, import.meta.url)), 'utf8');
const run = (name, overrides = {}) => checkWorkflowText(fixture(name), name, resolveConfig(overrides));
const only = (name, rule, overrides) => run(name, overrides).filter((v) => v.rule === rule);
const lines = (vs) => vs.map((v) => v.line);
const ruleOf = (text, rule, overrides) => checkWorkflowText(text, 'x.yml', resolveConfig(overrides)).filter((v) => v.rule === rule);

test('timeout-required: passing file, reusable-workflow job exempt', () => {
  assert.deepEqual(only('timeout-pass.yml', 'timeout-required'), []);
});

test('timeout-required: missing, zero and over-the-maximum timeouts, by line', () => {
  const vs = only('timeout-fail.yml', 'timeout-required');
  assert.deepEqual(lines(vs), [7, 10, 16]);
  assert.match(vs[0].message, /job slow.*600.*maximum 60/);
  assert.match(vs[1].message, /job missing.*missing/);
  assert.match(vs[2].message, /job zero/);
  assert.equal(vs[0].file, 'timeout-fail.yml');
});

test('timeout-required: maxMinutes is configurable, expressions pass', () => {
  assert.deepEqual(lines(only('timeout-fail.yml', 'timeout-required', { rules: { 'timeout-required': { maxMinutes: 1000 } } })), [10, 16]);
  assert.deepEqual(ruleOf('on: push\njobs:\n  a:\n    timeout-minutes: ${{ vars.T }}\n', 'timeout-required'), []);
});

test('permissions-required: top level or every job passes', () => {
  assert.deepEqual(only('permissions-pass-top.yml', 'permissions-required'), []);
  assert.deepEqual(only('permissions-pass-jobs.yml', 'permissions-required'), []);
});

test('permissions-required: missing block names the job and line', () => {
  const vs = only('permissions-fail-missing.yml', 'permissions-required');
  assert.equal(vs.length, 1);
  assert.equal(vs[0].line, 4);
  assert.match(vs[0].message, /job a: no permissions block/);
});

test('permissions-required: write-all rejected at both levels', () => {
  assert.deepEqual(lines(only('permissions-fail-write-all.yml', 'permissions-required')), [3, 8]);
});

test('permissions-required: a workflow with no jobs and no permissions is reported at line 1', () => {
  assert.deepEqual(lines(ruleOf('on: push\n', 'permissions-required')), [1]);
});

test('pinned-actions: SHA, local and digest-pinned docker pass', () => {
  assert.deepEqual(only('pinned-pass.yml', 'pinned-actions'), []);
});

test('pinned-actions: tags, branches, no ref and unpinned docker fail', () => {
  const vs = only('pinned-fail.yml', 'pinned-actions');
  assert.deepEqual(lines(vs), [9, 10, 11, 12]);
  assert.match(vs[0].message, /actions\/checkout@v4.*40-character/);
  assert.match(vs[1].message, /no ref/);
  assert.match(vs[3].message, /digest/);
});

test('pinned-actions: allow-listed owners may use tags (case-insensitive)', () => {
  const vs = only('pinned-fail.yml', 'pinned-actions', { rules: { 'pinned-actions': { allowTagOwners: ['Actions'] } } });
  assert.deepEqual(lines(vs), [10, 11, 12]);
});

test('pinned-actions: a job-level reusable workflow must be pinned too', () => {
  assert.deepEqual(lines(ruleOf('on: push\njobs:\n  call:\n    uses: acme/shared/.github/workflows/x.yml@main\n', 'pinned-actions')), [4]);
});

test('concurrency-required: only for configured workflow names', () => {
  const cfg = { rules: { 'concurrency-required': { workflowPatterns: ['Deploy*'] } } };
  assert.deepEqual(only('concurrency-pass.yml', 'concurrency-required', cfg), []);
  const vs = only('concurrency-fail.yml', 'concurrency-required', cfg);
  assert.equal(vs.length, 1);
  assert.match(vs[0].message, /Deploy shop.*job a.*concurrency/);
  assert.deepEqual(only('concurrency-fail.yml', 'concurrency-required'), [], 'no patterns configured: nothing required');
  assert.deepEqual(only('concurrency-fail.yml', 'concurrency-required', { rules: { 'concurrency-required': { workflowPatterns: ['Build*'] } } }), []);
});

test('concurrency-required: per-job concurrency satisfies the rule', () => {
  const text = 'name: Deploy x\non: push\njobs:\n  a:\n    concurrency: g\n';
  assert.deepEqual(ruleOf(text, 'concurrency-required', { rules: { 'concurrency-required': { workflowPatterns: ['Deploy x'] } } }), []);
});

test('no-secrets-in-run: env indirection passes', () => {
  assert.deepEqual(only('secrets-pass.yml', 'no-secrets-in-run'), []);
});

test('no-secrets-in-run: inline and block run scripts fail at the exact line', () => {
  assert.deepEqual(lines(only('secrets-fail.yml', 'no-secrets-in-run')), [9, 12]);
});

test('forbid-pull-request-target-checkout: no head checkout passes', () => {
  assert.deepEqual(only('prt-pass.yml', 'forbid-pull-request-target-checkout'), []);
});

test('forbid-pull-request-target-checkout: head checkout is fine under a different trigger', () => {
  assert.deepEqual(only('prt-pass-other-trigger.yml', 'forbid-pull-request-target-checkout'), []);
});

test('forbid-pull-request-target-checkout: head ref checkout and gh pr checkout fail', () => {
  const vs = only('prt-fail.yml', 'forbid-pull-request-target-checkout');
  assert.deepEqual(lines(vs), [11, 12]);
  assert.match(vs[0].message, /pull request head \(ref\)/);
  assert.match(vs[1].message, /gh pr checkout/);
});

test('each rule can be switched off, and severity changed', () => {
  const off = Object.fromEntries(['timeout-required', 'permissions-required', 'pinned-actions', 'no-secrets-in-run'].map((r) => [r, { enabled: false }]));
  assert.deepEqual(run('timeout-fail.yml', { rules: off }), []);
  const warn = only('timeout-fail.yml', 'timeout-required', { rules: { 'timeout-required': { severity: 'warn' } } });
  assert.ok(warn.length && warn.every((v) => v.severity === 'warn'));
});

test('unparsed: a file with an anchor is reported, not guessed', () => {
  const vs = ruleOf('on: push\nx: &a 1\njobs: {}\n', 'unparsed');
  assert.equal(vs.length, 1);
  assert.deepEqual({ line: vs[0].line, severity: vs[0].severity }, { line: 2, severity: 'error' });
  assert.match(vs[0].message, /anchor.*not checked/);
});

test('unparsed: non-mapping document, and the rule can be disabled', () => {
  assert.equal(ruleOf('- a\n', 'unparsed').length, 1);
  assert.deepEqual(checkWorkflowText('x: &a 1\n', 'x.yml', resolveConfig({ rules: { unparsed: { enabled: false } } })), []);
});

test('checkWorkflows reads .yml and .yaml in a directory, sorted, ignoring other files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cig-'));
  try {
    writeFileSync(join(dir, 'b.yaml'), 'on: push\njobs:\n  a:\n    steps: []\n');
    writeFileSync(join(dir, 'a.yml'), 'on: push\n');
    writeFileSync(join(dir, 'notes.txt'), 'x');
    const r = checkWorkflows(dir, resolveConfig());
    assert.deepEqual(r.files, ['a.yml', 'b.yaml']);
    assert.ok(r.violations.some((v) => v.file.endsWith('b.yaml') && v.rule === 'timeout-required'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('checkWorkflows names a missing directory', () => {
  assert.throws(() => checkWorkflows(join(tmpdir(), 'cig-does-not-exist'), resolveConfig()), /workflow directory not found: .*cig-does-not-exist/);
});
