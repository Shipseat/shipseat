import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { planInstall, planUninstall } from '../src/settings.mjs';
import { spawnCli, tempDir } from './helpers.mjs';

const settingsFile = (root) => join(root, '.claude', 'settings.json');
const install = (root, ...args) => spawnCli('install.mjs', ['--dir', root, ...args]);
const uninstall = (root, ...args) => spawnCli('src/cli/uninstall.mjs', ['--dir', root, ...args]);
const read = (root) => JSON.parse(readFileSync(settingsFile(root), 'utf8'));
const commandsOf = (settings) => Object.values(settings.hooks ?? {}).flatMap((g) => g.flatMap((x) => x.hooks.map((h) => h.command)));

test('install with no --hooks installs nothing and says how to choose', (t) => {
  const root = tempDir(t, { near: true });
  const r = install(root);
  assert.equal(r.status, 1);
  assert.match(r.lines.find((l) => l.event === 'install.fail').message, /--hooks/);
  assert.equal(existsSync(settingsFile(root)), false);
  const bad = install(root, '--hooks', 'guard-git,nope');
  assert.equal(bad.status, 1);
  assert.match(bad.lines.find((l) => l.event === 'install.fail').message, /unknown hook nope/);
});

test('install --dry-run prints the exact change and writes nothing', (t) => {
  const root = tempDir(t, { near: true });
  const r = install(root, '--hooks', 'guard-git,record-result', '--dry-run');
  assert.equal(r.status, 0);
  assert.equal(existsSync(join(root, '.claude')), false);
  const adds = r.lines.filter((l) => l.event === 'install.hook.add');
  assert.deepEqual(adds.map((l) => l.hook), ['guard-git', 'record-result']);
  assert.ok(r.lines.some((l) => l.event === 'install.write.plan'));
  const manifest = r.lines.find((l) => l.event === 'install.manifest');
  assert.deepEqual(manifest.hooks, ['guard-git', 'record-result']);
  assert.ok(manifest.untouched[0].endsWith('settings.local.json'));
});

test('install writes only chosen hooks with relative node commands and marker fields', (t) => {
  const root = tempDir(t, { near: true });
  assert.equal(install(root, '--hooks', 'guard-git').status, 0);
  const s = read(root);
  assert.deepEqual(Object.keys(s), ['hooks']);
  assert.deepEqual(Object.keys(s.hooks), ['PreToolUse']);
  const group = s.hooks.PreToolUse[0];
  assert.equal(group.matcher, 'Bash');
  const [h] = group.hooks;
  assert.equal(h.type, 'command');
  assert.equal(h._managedBy, 'dev-guards');
  assert.equal(h._hook, 'guard-git');
  assert.match(h.command, /^node \S*hooks\/guard-git\.mjs$|^node ".*hooks\/guard-git\.mjs"$/);
  assert.equal(isAbsolute(h.command.slice(5).replace(/"/g, '')), false, 'path is relative');
  assert.doesNotMatch(h.command, /\\/);
});

test('install all three hooks maps to the right events', (t) => {
  const root = tempDir(t, { near: true });
  install(root, '--hooks', 'guard-git,guard-push,record-result');
  const s = read(root);
  assert.deepEqual(s.hooks.PreToolUse[0].hooks.map((h) => h._hook), ['guard-git', 'guard-push']);
  assert.deepEqual(s.hooks.PostToolUse[0].hooks.map((h) => h._hook), ['record-result']);
});

test('install twice is a no-op that says so; adding another hook later keeps the first', (t) => {
  const root = tempDir(t, { near: true });
  install(root, '--hooks', 'guard-git');
  const before = readFileSync(settingsFile(root), 'utf8');
  const again = install(root, '--hooks', 'guard-git');
  assert.equal(again.status, 0);
  assert.ok(again.lines.some((l) => l.event === 'install.noop'));
  assert.ok(!again.lines.some((l) => l.event === 'install.write'));
  assert.equal(readFileSync(settingsFile(root), 'utf8'), before);
  install(root, '--hooks', 'guard-push');
  assert.equal(commandsOf(read(root)).length, 2);
});

test('install keeps foreign settings and hooks, never touches settings.local.json', (t) => {
  const root = tempDir(t, { near: true });
  mkdirSync(join(root, '.claude'));
  const foreign = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node scripts/my-hook.mjs' }] }, { matcher: 'Edit', hooks: [{ type: 'command', command: 'node scripts/edit.mjs' }] }], Stop: [{ hooks: [{ type: 'command', command: 'node s.mjs' }] }] }, permissions: { allow: ['Bash(ls)'] } };
  writeFileSync(settingsFile(root), JSON.stringify(foreign, null, 2));
  const local = '{"personal": true}\n';
  writeFileSync(join(root, '.claude', 'settings.local.json'), local);
  install(root, '--hooks', 'guard-git');
  const s = read(root);
  assert.deepEqual(s.permissions, foreign.permissions);
  assert.deepEqual(s.hooks.Stop, foreign.hooks.Stop);
  assert.deepEqual(s.hooks.PreToolUse[1], foreign.hooks.PreToolUse[1]);
  assert.equal(s.hooks.PreToolUse[0].hooks.length, 2, 'joins the existing Bash group');
  assert.equal(s.hooks.PreToolUse[0].hooks[0].command, 'node scripts/my-hook.mjs');
  assert.equal(readFileSync(join(root, '.claude', 'settings.local.json'), 'utf8'), local);
  uninstall(root);
  assert.equal(readFileSync(join(root, '.claude', 'settings.local.json'), 'utf8'), local);
});

test('uninstall removes only its own entries and returns the file to its original content', (t) => {
  const root = tempDir(t, { near: true });
  mkdirSync(join(root, '.claude'));
  const original = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node scripts/my-hook.mjs' }] }] }, model: 'x' };
  writeFileSync(settingsFile(root), JSON.stringify(original, null, 2) + '\n');
  install(root, '--hooks', 'guard-git,guard-push,record-result');
  const r = uninstall(root);
  assert.equal(r.status, 0);
  assert.deepEqual(read(root), original);
  const again = uninstall(root);
  assert.ok(again.lines.some((l) => l.event === 'uninstall.noop'));
});

test('uninstall --hooks removes only the named hook; --dry-run changes nothing', (t) => {
  const root = tempDir(t, { near: true });
  install(root, '--hooks', 'guard-git,guard-push,record-result');
  const before = readFileSync(settingsFile(root), 'utf8');
  const dry = uninstall(root, '--hooks', 'guard-push', '--dry-run');
  assert.ok(dry.lines.some((l) => l.event === 'uninstall.hook.remove' && l.hook === 'guard-push'));
  assert.equal(readFileSync(settingsFile(root), 'utf8'), before);
  uninstall(root, '--hooks', 'guard-push');
  assert.deepEqual(read(root).hooks.PreToolUse[0].hooks.map((h) => h._hook), ['guard-git']);
  assert.equal(read(root).hooks.PostToolUse[0].hooks.length, 1);
});

test('uninstall on a repo with no settings file is a no-op and creates nothing', (t) => {
  const root = tempDir(t, { near: true });
  const r = uninstall(root);
  assert.equal(r.status, 0);
  assert.equal(existsSync(join(root, '.claude')), false);
});

test('a moved hook path is updated in place, not duplicated (simulated)', () => {
  const first = planInstall({}, [{ name: 'guard-git', command: 'node old/guard-git.mjs' }]).next;
  const moved = planInstall(first, [{ name: 'guard-git', command: 'node new/guard-git.mjs' }]);
  assert.deepEqual(moved.changes.map((c) => c.action), ['update']);
  assert.deepEqual(commandsOf(moved.next), ['node new/guard-git.mjs']);
});

test('settings with the wrong shape fail with a named error and are not overwritten', (t) => {
  const root = tempDir(t, { near: true });
  mkdirSync(join(root, '.claude'));
  writeFileSync(settingsFile(root), '{ not json');
  const r = install(root, '--hooks', 'guard-git');
  assert.equal(r.status, 1);
  assert.match(r.lines.find((l) => l.event === 'install.fail').message, /settings\.json/);
  assert.equal(readFileSync(settingsFile(root), 'utf8'), '{ not json');
  assert.throws(() => planInstall({ hooks: [] }, [{ name: 'guard-git', command: 'node x' }]), /"hooks" must be an object/);
  assert.throws(() => planInstall({ hooks: { PreToolUse: {} } }, [{ name: 'guard-git', command: 'node x' }]), /hooks\.PreToolUse must be a list/);
  assert.throws(() => planUninstall({ hooks: { PreToolUse: 3 } }), /hooks\.PreToolUse must be a list/);
});

test('the installed command runs the hook from the repo root (end to end)', (t) => {
  const root = tempDir(t, { near: true });
  install(root, '--hooks', 'guard-git');
  const [, ...rest] = commandsOf(read(root))[0].split(' ');
  const rel = rest.join(' ').replace(/^"|"$/g, '');
  const r = spawnSync(process.execPath, [rel], { cwd: root, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git reset --hard' } }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /guard-git\.block/);
});

test('a repo reached through a symlink still gets a working hook path', { skip: process.platform === 'win32' && 'POSIX symlink semantics' }, (t) => {
  const real = tempDir(t, { near: true });
  const link = join(tempDir(t, { near: true }), 'linked-repo');
  symlinkSync(real, link, 'dir');
  install(link, '--hooks', 'guard-git');
  const [, ...rest] = commandsOf(read(link))[0].split(' ');
  const rel = rest.join(' ').replace(/^"|"$/g, '');
  const r = spawnSync(process.execPath, [rel], { cwd: link, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git reset --hard' } }), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: link } });
  assert.equal(r.status, 2, r.stderr);
});
