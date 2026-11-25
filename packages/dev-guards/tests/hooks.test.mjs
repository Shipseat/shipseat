import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { runHook, isFailure } from '../src/hooks.mjs';
import { readState, recordOutcome, failureCount } from '../src/state.mjs';
import { bash, spawnHook, tempDir } from './helpers.mjs';

const stateOf = (root) => join(root, '.dev-guards', 'state.json');
const result = (command, exit, session = 's1') => ({ ...bash(command, { session_id: session }), tool_response: { exit_code: exit, stdout: 'SECRET OUTPUT' } });

test('guard-git: blocks a force push to main with exit 2 and a log-contract reason on stderr', (t) => {
  const root = tempDir(t);
  const r = spawnHook('guard-git', bash('ls && git push --force origin main'), { root });
  assert.equal(r.status, 2);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].event, 'guard-git.block');
  assert.equal(r.lines[0].level, 'error');
  assert.equal(r.lines[0].rule, 'force-push');
  assert.match(r.lines[0].message, /Force push to main is blocked/);
});

test('guard-git: allows safe commands, non-Bash tools and mentions inside echo', (t) => {
  const root = tempDir(t);
  for (const input of [
    bash('git status'),
    bash('echo "git push --force origin main"'),
    bash('git push --force-with-lease origin feature/cart'),
    { tool_name: 'Edit', tool_input: { file_path: 'a.txt' } },
    { tool_name: 'Bash', tool_input: {} },
    { tool_name: 'Bash' },
  ]) {
    const r = spawnHook('guard-git', input, { root });
    assert.equal(r.status, 0, JSON.stringify(input));
    assert.equal(r.stderr, '');
  }
});

test('guard-git: honours dev-guards.config.json (rule off, custom protected branch)', (t) => {
  const root = tempDir(t);
  writeFileSync(join(root, 'dev-guards.config.json'), JSON.stringify({ protectedBranches: ['release'], rules: { 'reset-hard': false } }));
  assert.equal(spawnHook('guard-git', bash('git reset --hard'), { root }).status, 0);
  assert.equal(spawnHook('guard-git', bash('git push origin release'), { root }).status, 2);
  assert.equal(spawnHook('guard-git', bash('git push origin main'), { root }).status, 0);
});

test('fail open on garbage stdin, empty stdin, wrong JSON type and bad config', (t) => {
  const root = tempDir(t);
  for (const hook of ['guard-git', 'guard-push', 'record-result']) {
    for (const input of ['not json {{{', '', '[]', 'null', '42']) {
      const r = spawnHook(hook, input, { root });
      assert.equal(r.status, 0, `${hook} on ${JSON.stringify(input)}`);
      assert.equal(r.lines[0].level, 'warn');
      assert.equal(r.lines[0].event, 'hook.input.invalid');
    }
  }
  writeFileSync(join(root, 'dev-guards.config.json'), '{"nonsense": true}');
  const r = spawnHook('guard-git', bash('git reset --hard'), { root });
  assert.equal(r.status, 0);
  assert.equal(r.lines[0].event, 'hook.config.invalid');
  assert.match(r.lines[0].message, /nonsense/);
});

test('runHook: a throwing handler fails open with a warning', async (t) => {
  const lines = [];
  const stderr = new Writable({ write(chunk, _e, cb) { lines.push(JSON.parse(chunk.toString())); cb(); } });
  const code = await runHook('x-hook', () => { throw new Error('boom'); }, { stdin: Readable.from([JSON.stringify({ tool_name: 'Bash' })]), stderr, env: {}, cwd: tempDir(t) });
  assert.equal(code, 0);
  assert.equal(lines[0].event, 'hook.error');
  assert.match(lines[0].message, /boom/);
});

test('isFailure reads exit code or is_error', () => {
  assert.equal(isFailure({ exit_code: 1 }), true);
  assert.equal(isFailure({ exitCode: 2 }), true);
  assert.equal(isFailure({ exit_code: 0 }), false);
  assert.equal(isFailure({ is_error: true }), true);
  assert.equal(isFailure({ stdout: 'ok' }), false);
  assert.equal(isFailure('text'), false);
  assert.equal(isFailure(undefined, { is_error: true }), true);
  assert.equal(isFailure(undefined), false);
});

test('record-result: counts failures, resets on pass, ignores non-test commands', (t) => {
  const root = tempDir(t);
  const rec = (command, exit, session) => spawnHook('record-result', result(command, exit, session), { root });
  rec('npm test', 1);
  rec('node --test tests/*.test.mjs', 1);
  assert.equal(failureCount(stateOf(root), 's1'), 2);
  rec('ls -la', 1);
  rec('echo "npm test"', 1);
  assert.equal(failureCount(stateOf(root), 's1'), 2, 'non-test commands are not recorded');
  rec('cd shop && pytest -q', 1);
  assert.equal(failureCount(stateOf(root), 's1'), 3);
  const r = rec('npm test', 0);
  assert.equal(r.status, 0);
  assert.equal(failureCount(stateOf(root), 's1'), 0);
});

test('record-result: stores truncated command, timestamps, no output; is_error counts as failure', (t) => {
  const root = tempDir(t);
  const long = `npm test -- ${'x'.repeat(500)}`;
  spawnHook('record-result', { ...bash(long), tool_response: { is_error: true, stdout: 'TOP SECRET OUTPUT' } }, { root });
  const text = readFileSync(stateOf(root), 'utf8');
  assert.doesNotMatch(text, /TOP SECRET OUTPUT/);
  const entry = readState(stateOf(root)).sessions.s1;
  assert.equal(entry.consecutiveFailures, 1);
  assert.equal(entry.lastResult, 'fail');
  assert.ok(entry.lastCommand.length <= 200);
  assert.ok(!Number.isNaN(Date.parse(entry.lastAt)) && !Number.isNaN(Date.parse(entry.firstSeenAt)));
});

test('record-result: sessions are isolated', (t) => {
  const root = tempDir(t);
  spawnHook('record-result', result('npm test', 1, 'a'), { root });
  spawnHook('record-result', result('npm test', 1, 'a'), { root });
  spawnHook('record-result', result('npm test', 1, 'b'), { root });
  assert.equal(failureCount(stateOf(root), 'a'), 2);
  assert.equal(failureCount(stateOf(root), 'b'), 1);
  spawnHook('record-result', result('npm test', 0, 'a'), { root });
  assert.equal(failureCount(stateOf(root), 'a'), 0);
  assert.equal(failureCount(stateOf(root), 'b'), 1);
  assert.equal(failureCount(stateOf(root), 'never-seen'), 0);
});

test('record-result: custom patterns and stateDir from config; corrupt state is replaced with a warning', (t) => {
  const root = tempDir(t);
  writeFileSync(join(root, 'dev-guards.config.json'), JSON.stringify({ testCommandPatterns: ['^make check$'], stateDir: 'var/guards' }));
  spawnHook('record-result', result('npm test', 1), { root });
  assert.equal(existsSync(join(root, 'var', 'guards', 'state.json')), false, 'npm test no longer matches');
  spawnHook('record-result', result('make check', 1), { root });
  const file = join(root, 'var', 'guards', 'state.json');
  assert.equal(failureCount(file, 's1'), 1);
  writeFileSync(file, '{corrupt');
  const r = spawnHook('record-result', result('make check', 1), { root });
  assert.equal(r.status, 0);
  assert.ok(r.lines.some((l) => l.event === 'state.reset'));
  assert.equal(failureCount(file, 's1'), 1);
});

test('guard-push: allowed below the threshold, blocked at it, reason shows the count', (t) => {
  const root = tempDir(t);
  const push = () => spawnHook('guard-push', bash('git push origin feature/cart'), { root });
  assert.equal(push().status, 0);
  for (let i = 1; i <= 3; i++) {
    assert.equal(push().status, 0, `push allowed with ${i - 1} failures`);
    spawnHook('record-result', result('npm test', 1), { root });
  }
  const r = push();
  assert.equal(r.status, 2);
  assert.equal(r.lines[0].event, 'guard-push.block');
  assert.equal(r.lines[0].rule, 'push-after-failures');
  assert.match(r.lines[0].message, /3 consecutive/);
  assert.match(r.lines[0].message, /passing run resets/);
  assert.equal(spawnHook('guard-push', bash('git status'), { root }).status, 0, 'only pushes are blocked');
  assert.equal(spawnHook('guard-push', bash('echo "git push"'), { root }).status, 0, 'mention is not a push');
  assert.equal(spawnHook('guard-push', bash('ls && git -C shop push'), { root }).status, 2, 'any push form');
  assert.equal(spawnHook('guard-push', bash('git push', { session_id: 'other' }), { root }).status, 0, 'other session unaffected');
  spawnHook('record-result', result('npm test', 0), { root });
  assert.equal(push().status, 0, 'a pass resets');
});

test('guard-push: threshold and exempt branches come from config', (t) => {
  const root = tempDir(t);
  writeFileSync(join(root, 'dev-guards.config.json'), JSON.stringify({ maxFailuresBeforePushBlock: 1, pushExemptBranches: ['wip/scratch'] }));
  spawnHook('record-result', result('npm test', 1), { root });
  assert.equal(spawnHook('guard-push', bash('git push origin feature/cart'), { root }).status, 2);
  assert.equal(spawnHook('guard-push', bash('git push origin wip/scratch'), { root }).status, 0);
  assert.equal(spawnHook('guard-push', bash('git push origin wip/scratch feature/cart'), { root }).status, 2);
});

test('guard-push: unreadable state file fails open with a warning naming it', (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, '.dev-guards'));
  writeFileSync(stateOf(root), '{broken');
  const r = spawnHook('guard-push', bash('git push origin feature/cart'), { root });
  assert.equal(r.status, 0);
  assert.equal(r.lines[0].event, 'state.unreadable');
  assert.match(r.lines[0].message, /state\.json/);
});

test('state: recordOutcome keeps at most 100 sessions', (t) => {
  const file = join(tempDir(t), 's.json');
  for (let i = 0; i < 105; i++) recordOutcome(file, `s${i}`, { passed: false, command: 'npm test', now: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
  const sessions = Object.keys(readState(file).sessions);
  assert.equal(sessions.length, 100);
  assert.ok(!sessions.includes('s0') && sessions.includes('s104'));
});

test('state: a bad file raises an error naming the file', (t) => {
  const file = join(tempDir(t), 's.json');
  writeFileSync(file, '[]');
  assert.throws(() => readState(file), (e) => e.message.includes(file));
  writeFileSync(file, 'x');
  assert.throws(() => readState(file), (e) => e.message.includes(file));
});
