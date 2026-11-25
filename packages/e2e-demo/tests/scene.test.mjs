import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, loadConfig, resolveConfig } from '../src/config.mjs';
import { computeCoverage, loadCoverage } from '../src/coverage.mjs';
import { loadSceneFiles, validateScene, validateScenes } from '../src/scene.mjs';
import { ok, scene, step, tempDir } from './helpers.mjs';

const good = () => scene('s1', [step('a', { path: '/' }, [ok()])], { covers: ['f1'], tags: ['t'] });
const errorsOf = (s) => validateScene(s, 'file.json');
const has = (list, re) => assert.ok(list.some((m) => re.test(m)), `expected ${re} in ${JSON.stringify(list)}`);

test('a good scene validates', () => assert.deepEqual(errorsOf(good()), []));

test('a scene with no assertion fails validation', () => {
  has(errorsOf(scene('s1', [step('a', {}, [])])), /scene s1: has no assertion/);
  has(errorsOf(scene('s1', [{ id: 'a', action: { name: 'x' } }])), /no assertion/);
});

test('an expectation only in cleanup does not count as an assertion', () => {
  has(errorsOf(scene('s1', [step('a', {}, [])], { cleanup: [step('c', {}, [ok()])] })), /no assertion/);
});

test('unknown fields are rejected at every level', () => {
  has(errorsOf({ ...good(), extra: 1 }), /scene s1: unknown field extra/);
  const s = good();
  s.steps[0].bogus = true;
  has(errorsOf(s), /step a: unknown field bogus/);
  const t = good();
  t.steps[0].action.extra = 1;
  has(errorsOf(t), /action: unknown field extra/);
  const u = good();
  u.steps[0].expect[0].more = 1;
  has(errorsOf(u), /unknown field more/);
});

test('unknown op is rejected and lists the valid ones', () => {
  const s = good();
  s.steps[0].expect = [{ path: 'status', op: 'startsWith', value: 'x' }];
  has(errorsOf(s), /unknown op "startsWith"; use one of equals, notEquals/);
});

test('op value rules', () => {
  const bad = (expectation) => { const s = good(); s.steps[0].expect = [expectation]; return errorsOf(s); };
  has(bad({ path: 'a', op: 'equals' }), /op equals needs a value/);
  has(bad({ path: 'a', op: 'lt', value: 'x' }), /needs a number/);
  has(bad({ path: 'a', op: 'oneOf', value: [] }), /oneOf needs a non-empty list/);
  has(bad({ path: 'a', op: 'matches', value: '(' }), /invalid pattern/);
  has(bad({ path: 'a', op: 'matches', value: 3 }), /matches needs a pattern string/);
  has(bad({ path: 'a', op: 'exists', value: 'yes' }), /exists takes a boolean/);
  has(bad({ op: 'exists' }), /expect needs a path/);
  assert.deepEqual(bad({ path: 'a', op: 'lt', value: '{{limit}}' }), []);
});

test('duplicate step ids (also across cleanup) and bad ids are rejected', () => {
  has(errorsOf(scene('s1', [step('a', {}, [ok()]), step('a', {}, [ok()])])), /duplicate step id a/);
  has(errorsOf(scene('s1', [step('a', {}, [ok()])], { cleanup: [step('a', {}, [])] })), /duplicate step id a/);
  has(errorsOf(scene('bad id', [step('a', {}, [ok()])])), /id must match/);
});

test('shape errors name the scene', () => {
  has(errorsOf({ id: 's1', steps: [] }), /scene s1: title required/);
  has(errorsOf({ id: 's1', title: 't', steps: [] }), /steps must be a non-empty list/);
  has(errorsOf({ ...good(), covers: 'f1' }), /covers must be a list of strings/);
  has(errorsOf({ ...good(), timeoutMs: 0 }), /timeoutMs/);
  has(errorsOf({ ...good(), retries: -1 }), /retries/);
  has(errorsOf({ ...good(), module: '../x.mjs' }), /module must be a relative/);
  has(errorsOf({ ...good(), module: '/abs/x.mjs' }), /module must be a relative/);
  assert.deepEqual(errorsOf({ ...good(), module: 'sub/steps.mjs' }), []);
  has(errorsOf({ ...good(), cleanup: 'no' }), /cleanup must be a list/);
  has(errorsOf(null), /must be an object/);
  const s = good();
  s.steps[0].save = { 'bad name': 'body.id' };
  has(errorsOf(s), /save must map names/);
  const t = good();
  t.steps[0].action = { args: {} };
  has(errorsOf(t), /action needs a name/);
});

test('loadSceneFiles sorts by file name and ignores other files', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'b.scene.json'), JSON.stringify(good()));
  writeFileSync(join(dir, 'a.scene.json'), JSON.stringify({ ...good(), id: 's0' }));
  writeFileSync(join(dir, 'notes.txt'), 'x');
  assert.deepEqual(loadSceneFiles(dir).map((e) => e.scene.id), ['s0', 's1']);
});

test('loadSceneFiles names the broken file or directory', () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'broken.scene.json'), '{ nope');
  assert.throws(() => loadSceneFiles(dir), (err) => err.message.includes('broken.scene.json'));
  assert.throws(() => loadSceneFiles(join(dir, 'missing')), /cannot read scenes directory/);
});

test('validateScenes finds duplicate scene ids and unknown feature ids', () => {
  const entries = [{ file: 'one.scene.json', scene: good() }, { file: 'two.scene.json', scene: { ...good(), covers: ['nope'] } }];
  const list = validateScenes(entries, { features: [{ id: 'f1', title: 'F', area: 'a' }] });
  has(list, /scene s1: duplicate id in two\.scene\.json and one\.scene\.json/);
  has(list, /scene s1: covers unknown feature nope \(two\.scene\.json\)/);
  assert.deepEqual(validateScenes([entries[0]], { features: [{ id: 'f1', title: 'F', area: 'a' }] }), []);
});

test('coverage math: counts, areas, percent, unknown ids', () => {
  const coverage = { features: [{ id: 'f1', title: 'One', area: 'a' }, { id: 'f2', title: 'Two', area: 'a' }, { id: 'f3', title: 'Three', area: 'b' }] };
  const report = computeCoverage(coverage, [{ id: 's1', covers: ['f1', 'f3', 'ghost'] }, { id: 's2' }]);
  assert.equal(report.total, 3);
  assert.equal(report.covered, 2);
  assert.ok(Math.abs(report.percent - 66.6667) < 0.001);
  assert.deepEqual(report.areas.map((a) => [a.area, a.covered.map((f) => f.id), a.uncovered.map((f) => f.id)]), [['a', ['f1'], ['f2']], ['b', ['f3'], []]]);
  assert.deepEqual(report.unknown, [{ scene: 's1', feature: 'ghost' }]);
  assert.equal(computeCoverage({ features: [] }, []).percent, 100);
  assert.equal(computeCoverage(coverage, []).percent, 0);
});

test('loadCoverage validates the file and names it', () => {
  const dir = tempDir();
  const file = join(dir, 'coverage.json');
  writeFileSync(file, JSON.stringify({ features: [{ id: 'f1', title: 'x', area: 'a' }, { id: 'f1', title: 'y', area: 'a' }, { id: 'f2', title: 'z' }, { id: 'f3', title: 'x', area: 'a', more: 1 }], extra: 1 }));
  assert.throws(() => loadCoverage(file), (err) => [file, 'unknown field extra', 'f1: duplicate id', 'f2: area required', 'f3: unknown field more'].every((t) => err.message.includes(t)));
  assert.throws(() => loadCoverage(join(dir, 'missing.json')), /cannot read coverage file/);
  writeFileSync(file, '[]');
  assert.throws(() => loadCoverage(file), /must be an object/);
});

test('config: defaults apply and paths resolve against the base directory', () => {
  const dir = tempDir();
  const c = resolveConfig({}, { baseDir: dir });
  assert.equal(c.timeoutMs, DEFAULTS.timeoutMs);
  assert.equal(c.scenesDir, join(dir, 'scenes'));
  assert.equal(c.retries, 0);
  assert.equal(c.failOnFlaky, false);
});

test('config: every bad value is reported at once', () => {
  const dir = tempDir();
  assert.throws(
    () => resolveConfig({ driver: 'browser', surprise: 1, baseUrl: 'ftp://x', tokenEnv: 'Bearer abc.def', timeoutMs: 0, retries: 11, parallel: 0, failOnFlaky: 'yes', minCoveragePercent: 101, allowedHosts: [] }, { baseDir: dir, file: 'cfg.json' }),
    (err) => ['cfg.json', 'unknown key surprise', 'driver must be', 'baseUrl must use http', 'tokenEnv must be', 'timeoutMs', 'retries', 'parallel', 'failOnFlaky', 'minCoveragePercent', 'allowedHosts'].every((t) => err.message.includes(t)),
  );
});

test('config: the base URL host must be in allowedHosts', () => {
  assert.throws(() => resolveConfig({ baseUrl: 'https://shop.example.com', allowedHosts: ['127.0.0.1'] }), /baseUrl host shop\.example\.com is not in allowedHosts/);
  assert.equal(resolveConfig({ baseUrl: 'http://127.0.0.1:8080', allowedHosts: ['127.0.0.1:8080'] }).baseUrl, 'http://127.0.0.1:8080');
});

test('config: loadConfig reads a file and names it when unreadable', () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'sub', 'c.json'), JSON.stringify({ scenesDir: 'x' }));
  assert.equal(loadConfig(join(dir, 'sub', 'c.json')).scenesDir, join(dir, 'sub', 'x'));
  assert.throws(() => loadConfig(join(dir, 'nope.json')), /cannot read config .*nope\.json/);
  writeFileSync(join(dir, 'bad.json'), '[]');
  assert.throws(() => loadConfig(join(dir, 'bad.json')), /must be a JSON object/);
});
