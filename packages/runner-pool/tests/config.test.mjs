import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS, validateConfig, resolveConfig, loadConfig } from '../src/config.mjs';
import { demandErrors, assertDemand, fileDemandSource } from '../src/demand.mjs';
import { makeTmp } from './helpers.mjs';

const tmp = makeTmp();
after(() => tmp.remove());

test('defaults are valid and complete', () => {
  const { config, errors } = validateConfig({});
  assert.deepEqual(errors, []);
  assert.deepEqual(config, DEFAULTS);
  assert.ok(Object.isFrozen(DEFAULTS));
});

test('user values override defaults, including nested machine values', () => {
  const c = resolveConfig({ minRunners: 1, maxRunners: 3, labels: ['a'], machine: { size: 'big' } });
  assert.deepEqual([c.minRunners, c.maxRunners, c.labels, c.machine], [1, 3, ['a'], { size: 'big', image: DEFAULTS.machine.image }]);
  assert.equal(DEFAULTS.machine.size, 'small', 'defaults are not modified');
});

test('every problem is reported, naming the key', () => {
  const rows = [
    [{ bogus: 1 }, /unknown key bogus/],
    [{ machine: { colour: 'x' } }, /unknown key machine\.colour/],
    [{ machine: 'big' }, /machine must be an object/],
    [{ machine: { size: '' } }, /machine\.size must be a non-empty string/],
    [{ minRunners: 4, maxRunners: 3 }, /minRunners \(4\) must not exceed maxRunners \(3\)/],
    [{ maxRunners: 0 }, /maxRunners must be an integer >= 1/],
    [{ minRunners: -1 }, /minRunners must be an integer >= 0/],
    [{ jobsPerRunner: 1.5 }, /jobsPerRunner must be an integer >= 1/],
    [{ costPerRunnerHour: 0 }, /costPerRunnerHour must be a number > 0/],
    [{ maxSpendPerDay: '5' }, /maxSpendPerDay must be a number > 0/],
    [{ idleSeconds: -5 }, /idleSeconds must be a number >= 0/],
    [{ scaleUpCooldownSeconds: NaN }, /scaleUpCooldownSeconds must be a number >= 0/],
    [{ labels: ['ok', ''] }, /labels must be an array of non-empty strings/],
    [{ stateKey: '' }, /stateKey must be a non-empty string/],
    [{ namePrefix: 'Bad Name' }, /namePrefix must be/],
    [{ minRunners: 3, maxRunners: 3, costPerRunnerHour: 1, maxSpendPerDay: 50 }, /maxSpendPerDay \(50\) is below the cost of minRunners for a full day \(72\)/],
  ];
  for (const [user, expected] of rows) assert.match(validateConfig(user).errors.join(' | '), expected, JSON.stringify(user));
  assert.equal(validateConfig({ a: 1, b: 2, maxRunners: 0 }).errors.length, 3);
  assert.deepEqual(validateConfig([]).errors, ['config must be an object']);
  assert.throws(() => resolveConfig({ bogus: 1 }), /runner-pool config: unknown key bogus/);
});

test('loadConfig: explicit file, missing explicit file, missing default file, broken file', () => {
  const good = join(tmp.dir, 'good.json');
  writeFileSync(good, JSON.stringify({ maxRunners: 2 }));
  assert.equal(loadConfig(good).maxRunners, 2);
  assert.throws(() => loadConfig(join(tmp.dir, 'nope.json')), /config file not found: .*nope\.json/);
  assert.deepEqual(loadConfig(undefined, tmp.dir), DEFAULTS);
  const bad = join(tmp.dir, 'bad.json');
  writeFileSync(bad, '{ nope');
  assert.throws(() => loadConfig(bad), /cannot read config .*bad\.json/);
  writeFileSync(join(tmp.dir, 'runner-pool.config.json'), JSON.stringify({ minRunners: 1 }));
  assert.equal(loadConfig(undefined, tmp.dir).minRunners, 1);
});

test('demand validation names the failing field', () => {
  const ok = { queued: 1, running: 1, idle: 0, runners: [{ id: 'a', state: 'busy', ageSeconds: 5, idleSeconds: 0 }] };
  assert.deepEqual(demandErrors(ok), []);
  assert.deepEqual(demandErrors(null), ['demand must be an object']);
  assert.deepEqual(demandErrors({ queued: 0, running: 0, idle: 0 }), ['runners must be an array']);
  const bad = { queued: 1.5, running: 0, idle: 0, runners: [{ id: 'a b', state: 'sleeping', ageSeconds: -1 }, { id: 'x', state: 'idle', ageSeconds: 1, idleSeconds: 1 }, { id: 'x', state: 'idle', ageSeconds: 1, idleSeconds: 1 }] };
  const joined = demandErrors(bad).join(' | ');
  for (const part of ['queued must be an integer', 'runners[0].id must be', 'runners[0].state must be one of', 'runners[0].ageSeconds', 'runners[0].idleSeconds', 'runners[2].id x is duplicated']) assert.ok(joined.includes(part), part);
  assert.throws(() => assertDemand(bad, 'demand file x.json'), /^Error: demand file x\.json: queued/);
  assert.equal(assertDemand(ok), ok);
});

test('fileDemandSource reads on every call and names the file on errors', async () => {
  const file = join(tmp.dir, 'demand.json');
  writeFileSync(file, JSON.stringify({ queued: 1, running: 0, idle: 0, runners: [] }));
  const get = fileDemandSource(file);
  assert.equal((await get()).queued, 1);
  writeFileSync(file, JSON.stringify({ queued: 7, running: 0, idle: 0, runners: [] }));
  assert.equal((await get()).queued, 7);
  writeFileSync(file, 'not json');
  await assert.rejects(get(), /cannot read demand file .*demand\.json/);
  writeFileSync(file, '{"queued":-1}');
  await assert.rejects(get(), /demand file .*demand\.json: queued must be/);
  await assert.rejects(fileDemandSource(join(tmp.dir, 'missing.json'))(), /cannot read demand file .*missing\.json/);
});
