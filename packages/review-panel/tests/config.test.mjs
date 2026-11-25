import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS, validateConfig, resolveConfig, loadConfig } from '../src/config.mjs';
import { validateVerdict } from '../src/verdict.mjs';

const reviewer = { id: 'a', provider: 'p', model: 'm' };

test('defaults are valid apart from having no reviewers', () => {
  const { config, errors } = validateConfig({});
  assert.deepEqual(errors, []);
  assert.deepEqual(config, { ...DEFAULTS });
  assert.equal(config.onUnavailable, 'block');
  assert.equal(config.maxDiffBytes, 200000);
  assert.equal(config.repairAttempts, 1);
});

test('defaults are not shared between calls', () => {
  validateConfig({}).config.reviewers.push('x');
  assert.deepEqual(validateConfig({}).config.reviewers, []);
});

test('unknown keys are rejected, at the top and on reviewers', () => {
  assert.match(validateConfig({ nope: 1 }).errors[0], /unknown key nope/);
  assert.match(validateConfig({ reviewers: [{ ...reviewer, extra: 1 }] }).errors[0], /unknown key reviewers\[0\]\.extra/);
});

test('each bad value is named', () => {
  const bad = {
    rule: 'best', quorum: 0, weights: { ghost: 1 }, threshold: -1, onUnavailable: 'shrug', repairAttempts: -1,
    maxDiffBytes: 0, timeoutMs: 1.5, concurrency: 0, blockerOverrides: 'yes', promptFile: '', extraRedactPatterns: ['('], identity: '',
  };
  const text = validateConfig({ reviewers: [reviewer], ...bad }).errors.join('\n');
  for (const key of ['rule', 'quorum', 'weights.ghost', 'threshold', 'onUnavailable', 'repairAttempts', 'maxDiffBytes', 'timeoutMs', 'concurrency', 'blockerOverrides', 'promptFile', 'extraRedactPatterns[0]', 'identity']) {
    assert.ok(text.includes(key), `${key} missing from: ${text}`);
  }
});

test('reviewer errors: duplicate id, bad weight, missing model', () => {
  const text = validateConfig({ reviewers: [reviewer, { ...reviewer, weight: 0 }, { id: 'b', provider: 'p' }] }).errors.join('\n');
  assert.match(text, /reviewers\[1\]\.id a is used twice/);
  assert.match(text, /reviewers\[1\]\.weight/);
  assert.match(text, /reviewers\[2\]\.model/);
});

test('quorum above the reviewer count is an error only for the quorum rule', () => {
  assert.match(validateConfig({ reviewers: [reviewer], rule: 'quorum', quorum: 2 }).errors[0], /quorum 2 exceeds the 1 reviewers/);
  assert.deepEqual(validateConfig({ reviewers: [reviewer], rule: 'unanimous', quorum: 2 }).errors, []);
});

test('null and non-object configs are errors', () => {
  assert.match(validateConfig({ rule: null }).errors[0], /rule must not be null/);
  assert.deepEqual(validateConfig([]).errors, ['config must be an object']);
});

test('resolveConfig throws one error listing everything', () => {
  assert.throws(() => resolveConfig({ rule: 'x', nope: 1 }), (err) => /unknown key nope/.test(err.message) && /rule must be one of/.test(err.message));
});

test('loadConfig: defaults when the default file is missing, error when an explicit file is missing or broken', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rp-config-'));
  try {
    assert.equal(loadConfig(undefined, dir).rule, 'unanimous');
    assert.throws(() => loadConfig(join(dir, 'missing.json')), /config file not found/);
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{');
    assert.throws(() => loadConfig(bad), /cannot read config .*bad\.json/);
    writeFileSync(join(dir, 'review-panel.config.json'), JSON.stringify({ rule: 'majority' }));
    assert.equal(loadConfig(undefined, dir).rule, 'majority');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const good = { verdict: 'request-changes', summary: 's', findings: [{ severity: 'major', file: 'a.js', line: 2, message: 'm' }] };

test('verdict: valid output and a JSON string both pass', () => {
  assert.equal(validateVerdict(good).ok, true);
  assert.deepEqual(validateVerdict(JSON.stringify(good)).value, good);
});

test('verdict: strict about shape', () => {
  const cases = [
    [null, /JSON object/], ['{', /not valid JSON/], [[], /JSON object/],
    [{ ...good, extra: 1 }, /unknown field extra/],
    [{ ...good, verdict: 'maybe' }, /verdict must be/],
    [{ ...good, summary: 'x'.repeat(2001) }, /summary/],
    [{ ...good, summary: 5 }, /summary/],
    [{ ...good, findings: 'none' }, /findings must be an array/],
    [{ ...good, findings: [5] }, /findings\[0\] must be an object/],
    [{ ...good, findings: [{ ...good.findings[0], severity: 'huge' }] }, /severity/],
    [{ ...good, findings: [{ ...good.findings[0], file: '' }] }, /file/],
    [{ ...good, findings: [{ ...good.findings[0], line: 0 }] }, /line/],
    [{ ...good, findings: [{ ...good.findings[0], message: 'x'.repeat(1001) }] }, /message/],
    [{ ...good, findings: [{ ...good.findings[0], extra: 1 }] }, /findings\[0\]: unknown field extra/],
  ];
  for (const [input, pattern] of cases) {
    const r = validateVerdict(input);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.match(r.errors.join('; '), pattern);
  }
});

test('verdict: line is optional and boundary lengths pass', () => {
  const edge = { verdict: 'comment', summary: 'x'.repeat(2000), findings: [{ severity: 'nit', file: 'a', message: 'x'.repeat(1000) }] };
  assert.equal(validateVerdict(edge).ok, true);
});
