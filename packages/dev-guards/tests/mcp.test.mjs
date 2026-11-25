import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { planMcp, toEntry, validateMcpServers } from '../src/mcp.mjs';
import { spawnCli, tempDir } from './helpers.mjs';

const shop = { name: 'shop-db', command: 'npx', args: ['-y', 'shop-db-mcp', '--readonly'], env: ['SHOP_DB_URL'] };

test('valid servers produce entries with env references, never values', () => {
  assert.deepEqual(validateMcpServers([shop, { name: 'docs', command: 'node', args: ['tools/docs-server.mjs'] }]), []);
  assert.deepEqual(toEntry(shop), { command: 'npx', args: ['-y', 'shop-db-mcp', '--readonly'], env: { SHOP_DB_URL: '${SHOP_DB_URL}' }, _managedBy: 'dev-guards' });
  assert.deepEqual(toEntry({ name: 'x', command: 'node' }), { command: 'node', args: [], _managedBy: 'dev-guards' });
});

test('absolute paths are rejected in command and args', () => {
  const bad = (s) => validateMcpServers([{ name: 'x', command: 'node', ...s }]).join('\n');
  assert.match(bad({ command: '/usr/bin/node' }), /absolute path/);
  assert.match(bad({ command: 'C:\\tools\\node.exe' }), /absolute path/);
  assert.match(bad({ args: ['/ho' + 'me/dev/server.js'] }), /args\[0\] is an absolute path/);
  assert.match(bad({ args: ['C:/work/server.js'] }), /absolute path/);
  assert.match(bad({ args: ['--root=/srv/shop'] }), /absolute path/);
  assert.match(bad({ args: ['\\\\host\\share'] }), /absolute path/);
  assert.match(bad({ args: ['~/server.js'] }), /absolute path/);
});

test('secret-looking values are rejected', () => {
  const bad = (args) => validateMcpServers([{ name: 'x', command: 'node', args }]).join('\n');
  assert.match(bad(['sk' + '-abcdefghijklmnopqrstuvwxyz123456']), /literal secret/);
  assert.match(bad(['gh' + 'p_abcdefghijklmnopqrstuvwxyz0123456789']), /literal secret/);
  assert.match(bad(['abcdef0123456789abcdef0123456789abcdef']), /literal secret/);
  assert.match(bad(['--api-key=hunter2hunter2']), /secret-named option/);
  assert.match(bad(['--token', 'hunter2']), /secret-named option --token/);
  assert.match(bad(['postgres://user:pa55word' + '@db.example.test/shop']), /literal secret/);
  assert.equal(bad(['@shop/orders-mcp-server-with-a-long-name']), '');
});

test('structure errors name the server', () => {
  const e = validateMcpServers([
    { name: 'a', command: 'x', env: { KEY: 'literal' } }, { name: 'a', command: 'x' }, { name: 'b' },
    { name: 'c', command: 'x', env: ['KEY=value'] }, { name: 'bad name', command: 'x' }, { name: 'd', command: 'x', extra: 1 }, 'str',
  ]).join('\n');
  for (const needle of ['"a": env must be a list of variable NAMES', 'duplicate name', '"b": command required', '"c": env must be', 'mcpServers[4]: name', 'unknown key extra', 'mcpServers[6] must be an object']) assert.match(e, new RegExp(needle.replace(/[[\]]/g, '\\$&')));
  assert.deepEqual(validateMcpServers('x'), ['mcpServers must be a list']);
});

test('planMcp: creates, is idempotent, preserves foreign servers and other keys', () => {
  const foreign = { command: 'python', args: ['tools/own.py'] };
  const existing = { note: 'keep me', mcpServers: { own: foreign } };
  const first = planMcp(existing, [shop]);
  assert.deepEqual(first.changes.map((c) => [c.action, c.name]), [['add', 'shop-db']]);
  assert.deepEqual(first.next.mcpServers.own, foreign);
  assert.equal(first.next.note, 'keep me');
  assert.deepEqual(existing, { note: 'keep me', mcpServers: { own: foreign } }, 'input is not mutated');
  const second = planMcp(first.next, [shop]);
  assert.deepEqual(second.changes.map((c) => c.action), ['unchanged']);
  assert.deepEqual(second.next, first.next);
});

test('planMcp: updates changed entries, removes only its own stale entries, refuses foreign name clashes', () => {
  const base = planMcp({}, [shop, { name: 'docs', command: 'node', args: ['docs.mjs'] }]).next;
  base.mcpServers.own = { command: 'x' };
  const r = planMcp(base, [{ ...shop, args: ['-y', 'shop-db-mcp'] }]);
  assert.deepEqual(r.changes.map((c) => [c.action, c.name]), [['update', 'shop-db'], ['remove', 'docs']]);
  assert.deepEqual(Object.keys(r.next.mcpServers), ['shop-db', 'own']);
  assert.throws(() => planMcp({ mcpServers: { 'shop-db': { command: 'mine' } } }, [shop]), /"shop-db" already exists and was not added by dev-guards/);
  assert.throws(() => planMcp([], [shop]), /must be a JSON object/);
  assert.throws(() => planMcp({ mcpServers: [] }, [shop]), /mcpServers must be an object/);
});

test('mcp-config command: dry-run writes nothing, real run writes, rerun says nothing to change', (t) => {
  const root = tempDir(t);
  writeFileSync(join(root, 'dev-guards.config.json'), JSON.stringify({ mcpServers: [shop] }));
  const file = join(root, '.mcp.json');
  const dry = spawnCli('src/cli/mcp-config.mjs', ['--dir', root, '--dry-run']);
  assert.equal(dry.status, 0);
  assert.ok(dry.lines.some((l) => l.event === 'mcp.add' && l.entry.env.SHOP_DB_URL === '${SHOP_DB_URL}'));
  assert.ok(dry.lines.some((l) => l.event === 'mcp.write.plan'));
  assert.throws(() => readFileSync(file), /ENOENT/);

  assert.equal(spawnCli('src/cli/mcp-config.mjs', ['--dir', root]).status, 0);
  const written = readFileSync(file, 'utf8');
  assert.equal(JSON.parse(written).mcpServers['shop-db']._managedBy, 'dev-guards');
  const again = spawnCli('src/cli/mcp-config.mjs', ['--dir', root]);
  assert.ok(again.lines.some((l) => l.event === 'mcp.noop'));
  assert.equal(readFileSync(file, 'utf8'), written);
});

test('mcp-config command: invalid config and invalid .mcp.json fail with the file named, nothing written', (t) => {
  const root = tempDir(t);
  writeFileSync(join(root, 'dev-guards.config.json'), JSON.stringify({ mcpServers: [{ name: 'x', command: '/bin/x' }] }));
  const r = spawnCli('src/cli/mcp-config.mjs', ['--dir', root]);
  assert.equal(r.status, 1);
  assert.match(r.lines.find((l) => l.event === 'mcp-config.fail').message, /absolute path/);
  writeFileSync(join(root, 'dev-guards.config.json'), JSON.stringify({ mcpServers: [shop] }));
  writeFileSync(join(root, '.mcp.json'), '{ broken');
  const r2 = spawnCli('src/cli/mcp-config.mjs', ['--dir', root]);
  assert.equal(r2.status, 1);
  assert.match(r2.lines.find((l) => l.event === 'mcp-config.fail').message, /\.mcp\.json/);
  assert.equal(readFileSync(join(root, '.mcp.json'), 'utf8'), '{ broken');
});
