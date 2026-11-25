import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_ENV } from '../src/config.mjs';
import { compose, composeArgs, findExecutable, missingEnv, parseEnvFile } from '../src/stack.mjs';
import { runCommand, parseArgs } from '../src/cli.mjs';
import { collectLogger, workspace } from './helpers.mjs';

const fullEnv = Object.fromEntries(REQUIRED_ENV.map((n) => [n, 'value-for-test-' + n.length]));
const fakeSpawn = (code = 0) => {
  const calls = [];
  const spawn = (exe, args, opts) => {
    calls.push({ exe, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => { child.stdout.emit('data', 'container started\n'); child.emit('close', code); });
    return child;
  };
  return { spawn, calls };
};

test('up --dry-run logs the exact argument list and spawns and writes nothing', async () => {
  const { config } = workspace();
  const { spawn, calls } = fakeSpawn();
  const c = collectLogger();
  const r = await compose({ config, action: 'up', dryRun: true, log: c.log, env: {}, spawn, which: () => null });
  assert.equal(calls.length, 0);
  assert.equal(existsSync(config.outDir), false, 'no render in a dry run');
  assert.deepEqual(r.args, ['compose', '-f', join(config.outDir, 'docker-compose.yml'), 'up', '-d', '--wait']);
  assert.deepEqual(c.lines.find((l) => l.event === 'up.plan').args, r.args);
});

test('down --dry-run prints the down arguments', async () => {
  const { config } = workspace();
  const r = await compose({ config, action: 'down', dryRun: true, log: collectLogger().log, env: {} });
  assert.deepEqual(r.args.slice(-1), ['down']);
});

test('up with all variables renders, then spawns docker with a fixed argument array and no shell', async () => {
  const { config } = workspace();
  const { spawn, calls } = fakeSpawn();
  const c = collectLogger();
  await compose({ config, action: 'up', log: c.log, env: fullEnv, spawn, which: () => '/usr/bin/docker' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].exe, '/usr/bin/docker');
  assert.deepEqual(calls[0].args, ['compose', '-f', join(config.outDir, 'docker-compose.yml'), 'up', '-d', '--wait']);
  assert.equal(calls[0].opts.shell, false);
  assert.ok(existsSync(join(config.outDir, 'docker-compose.yml')), 'rendered first');
  assert.ok(c.lines.some((l) => l.event === 'docker.output' && l.message === 'container started'));
});

test('down runs without needing the secrets', async () => {
  const { config } = workspace();
  const { spawn, calls } = fakeSpawn();
  await compose({ config, action: 'down', log: collectLogger().log, env: {}, spawn, which: () => '/usr/bin/docker' });
  assert.deepEqual(calls[0].args.slice(-1), ['down']);
});

test('an .env file beside the config is passed with --env-file', () => {
  const { config, dir } = workspace();
  assert.ok(!composeArgs(config, 'up').includes('--env-file'));
  writeFileSync(join(dir, '.env'), 'X=1\n');
  assert.deepEqual(composeArgs(config, 'up').slice(3, 5), ['--env-file', join(dir, '.env')]);
});

test('up refuses when variables are missing, naming them but never values', async () => {
  const { config } = workspace();
  const { spawn, calls } = fakeSpawn();
  const env = { OAUTH2_PROXY_CLIENT_ID: 'super-secret-client-id', OAUTH2_PROXY_COOKIE_SECRET: '   ' };
  const err = await compose({ config, action: 'up', log: collectLogger().log, env, spawn, which: () => '/usr/bin/docker' }).catch((e) => e);
  assert.match(err.message, /OAUTH2_PROXY_CLIENT_SECRET, OAUTH2_PROXY_COOKIE_SECRET/);
  assert.doesNotMatch(err.message, /OAUTH2_PROXY_CLIENT_ID/);
  assert.ok(!err.message.includes('super-secret-client-id'));
  assert.equal(calls.length, 0);
  assert.equal(existsSync(config.outDir), false, 'nothing rendered when refused');
});

test('placeholder values count as missing; values from .env are accepted', () => {
  const { dir } = workspace();
  const envFile = join(dir, '.env');
  writeFileSync(envFile, REQUIRED_ENV.map((n) => `${n}=<${n.toLowerCase()}>`).join('\n') + '\n');
  assert.deepEqual(missingEnv({ env: {}, envFile }), REQUIRED_ENV);
  writeFileSync(envFile, REQUIRED_ENV.map((n) => `${n}="real-${n.length}"`).join('\n') + '\n');
  assert.deepEqual(missingEnv({ env: {}, envFile }), []);
  assert.deepEqual(missingEnv({ env: fullEnv, envFile: join(dir, 'nope') }), []);
});

test('up and down refuse with a clear message when docker is not found', async () => {
  const { config } = workspace();
  for (const action of ['up', 'down']) {
    await assert.rejects(compose({ config, action, log: collectLogger().log, env: fullEnv, which: () => null }), /docker not found on PATH/);
  }
});

test('a non-zero docker exit fails and names the exit code', async () => {
  const { config } = workspace();
  const { spawn } = fakeSpawn(3);
  await assert.rejects(compose({ config, action: 'up', log: collectLogger().log, env: fullEnv, spawn, which: () => 'docker' }), /exited with code 3/);
});

test('a spawn error is reported with the executable', async () => {
  const { config } = workspace();
  const spawn = () => { const c = new EventEmitter(); setImmediate(() => c.emit('error', new Error('ENOENT'))); return c; };
  await assert.rejects(compose({ config, action: 'down', log: collectLogger().log, env: {}, spawn, which: () => 'docker-x' }), /cannot start docker \(docker-x\): ENOENT/);
});

test('parseEnvFile skips comments and blanks', () => {
  assert.deepEqual(parseEnvFile('# c\n\nA=1\n  B = "two" \n#C=3\n'), { A: '1', B: 'two' });
});

test('findExecutable finds a file on PATH and returns null otherwise', () => {
  const { dir } = workspace();
  const name = process.platform === 'win32' ? 'tool.exe' : 'tool';
  writeFileSync(join(dir, name), '');
  assert.equal(findExecutable('tool', { PATH: dir }), join(dir, name));
  assert.equal(findExecutable('absent-tool', { PATH: dir }), null);
  assert.equal(findExecutable('tool', {}), null);
});

test('cli: unknown command, unknown flag and bad timeout are errors', async () => {
  const log = collectLogger().log;
  await assert.rejects(runCommand('launch', [], { log }), /unknown command launch/);
  assert.throws(() => parseArgs(['--nope']), /unknown argument --nope/);
  assert.throws(() => parseArgs(['--timeout', 'abc']), /--timeout must be a positive number/);
  assert.throws(() => parseArgs(['--config']), /--config needs a value/);
  assert.deepEqual(parseArgs(['--dry-run', '--once', '--timeout', '5', '--config', 'x.json']), { config: 'x.json', dryRun: true, once: true, timeout: 5 });
});

test('cli: a missing config file is reported by name', async () => {
  await assert.rejects(runCommand('render', ['--config', 'definitely-missing.json'], { log: collectLogger().log }), /definitely-missing\.json/);
});
