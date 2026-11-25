import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFixerEnv, runFixerCommand } from '../src/fixer.mjs';

const context = { change: '7', sha: 'abc123', reason: 'checks failing' };
const node = (script, extra = {}) => ({ command: process.execPath, args: ['-e', script], timeoutMs: 10000, env: [], ...extra });

test('buildFixerEnv passes only allowlisted names that exist, plus the context', () => {
  const env = buildFixerEnv(['KEEP', 'ABSENT'], { KEEP: '1', DROP: '2' }, context);
  assert.deepEqual(env, { KEEP: '1', PR_AUTOPILOT_CHANGE: '7', PR_AUTOPILOT_SHA: 'abc123', PR_AUTOPILOT_REASON: 'checks failing' });
});

test('the fixer process sees the allowlist and nothing else from the parent', async () => {
  const parent = { ...process.env, SHOP_ALLOWED: 'yes', SHOP_SECRET_VALUE: 'hidden', PATH: process.env.PATH };
  const res = await runFixerCommand({ fixer: node('process.stdout.write(JSON.stringify(process.env))', { env: ['SHOP_ALLOWED'] }), env: parent, context });
  assert.equal(res.ok, true);
  const seen = JSON.parse(res.output);
  assert.equal(seen.SHOP_ALLOWED, 'yes');
  assert.equal(seen.SHOP_SECRET_VALUE, undefined);
  assert.equal(seen.PR_AUTOPILOT_CHANGE, '7');
  const allowed = new Set(['SHOP_ALLOWED', 'PR_AUTOPILOT_CHANGE', 'PR_AUTOPILOT_SHA', 'PR_AUTOPILOT_REASON']);
  const winAdded = /^(__CF_USER_TEXT_ENCODING|PATH|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|PATHEXT|WINDIR|TEMP|TMP|HOMEDRIVE|HOMEPATH|LOGONSERVER|USERDOMAIN|USERNAME|USERPROFILE)$/i; // the OS adds some of these itself (Windows, macOS)
  const extra = Object.keys(seen).filter((k) => !allowed.has(k) && !winAdded.test(k));
  assert.deepEqual(extra, []);
});

test('a non-zero exit is a failure that names the exit code', async () => {
  const res = await runFixerCommand({ fixer: node('process.exit(3)'), context });
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, 3);
  assert.equal(res.timedOut, false);
  assert.match(res.error, /exited with 3/);
});

test('a fixer that runs past the timeout is killed and reported', async () => {
  const res = await runFixerCommand({ fixer: node('setTimeout(() => {}, 60000)', { timeoutMs: 1000 }), context });
  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.match(res.error, /timed out after 1000 ms/);
});

test('a command that cannot start is a failure, not an exception', async () => {
  const res = await runFixerCommand({ fixer: { command: 'no-such-fixer-program-xyz', args: [], timeoutMs: 5000, env: [] }, context });
  assert.equal(res.ok, false);
  assert.match(res.error, /cannot start fixer no-such-fixer-program-xyz/);
});

test('arguments are passed as given, never through a shell', async () => {
  const res = await runFixerCommand({ fixer: { command: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', 'a b; echo hacked'], timeoutMs: 10000, env: [] }, context });
  assert.equal(res.ok, true);
  assert.equal(res.output, 'a b; echo hacked');
});

test('output is capped to the last few thousand characters', async () => {
  const res = await runFixerCommand({ fixer: node('process.stdout.write("x".repeat(20000) + "END")'), context });
  assert.ok(res.output.length <= 4000);
  assert.ok(res.output.endsWith('END'));
});
