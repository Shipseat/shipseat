import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '@shipseat/log';
import { resolveConfig } from '../src/config.mjs';
import { supersededRuns, executeCancels } from '../src/cancel.mjs';

const run = (id, o = {}) => ({ id, workflow: 'Shop CI', branch: 'feature/cart', sha: `s${id}`, startedAt: `2030-01-01T10:0${id}:00Z`, status: 'in_progress', ...o });
const cfg = (o) => resolveConfig(o);

test('all active runs except the newest in a group are superseded', () => {
  assert.deepEqual(supersededRuns([run(1), run(2, { status: 'queued' }), run(3)], cfg()), [1, 2]);
});

test('input order does not matter, newest is by startedAt', () => {
  assert.deepEqual(supersededRuns([run(3), run(1), run(2)], cfg()), [1, 2]);
});

test('completed runs are never selected and do not count as newest', () => {
  assert.deepEqual(supersededRuns([run(1), run(2, { status: 'completed' }), run(3, { status: 'cancelled' })], cfg()), []);
  assert.deepEqual(supersededRuns([run(1), run(2), run(3, { status: 'completed' })], cfg()), [1]);
});

test('groups are workflow plus branch', () => {
  const runs = [run(1), run(2, { workflow: 'Lint' }), run(3, { branch: 'feature/other' }), run(4)];
  assert.deepEqual(supersededRuns(runs, cfg()), [1]);
});

test('the default branch and protected branches are never cancelled', () => {
  const runs = [run(1, { branch: 'main' }), run(2, { branch: 'main' }), run(3, { branch: 'release' }), run(4, { branch: 'release' })];
  assert.deepEqual(supersededRuns(runs, cfg({ protectedBranches: ['release'] })), []);
  assert.deepEqual(supersededRuns(runs, cfg()), [3]);
  assert.deepEqual(supersededRuns(runs, cfg({ defaultBranch: 'release' })), [1]);
});

test('neverCancel by workflow name, and by workflow plus branch', () => {
  const runs = [run(1), run(2), run(3, { workflow: 'Deploy' }), run(4, { workflow: 'Deploy' }), run(5, { workflow: 'Deploy', branch: 'b' }), run(6, { workflow: 'Deploy', branch: 'b' })];
  assert.deepEqual(supersededRuns(runs, cfg({ neverCancel: ['Deploy'] })), [1]);
  assert.deepEqual(supersededRuns(runs, cfg({ neverCancel: [{ workflow: 'Deploy', branch: 'b' }] })), [1, 3]);
  assert.deepEqual(supersededRuns(runs, cfg({ neverCancel: [{ workflow: 'Deploy' }, 'Shop CI'] })), []);
});

test('equal start times fall back to the higher id being newest', () => {
  const same = '2030-01-01T10:00:00Z';
  assert.deepEqual(supersededRuns([run(10, { startedAt: same }), run(9, { startedAt: same })], cfg()), [9]);
  assert.deepEqual(supersededRuns([run('a', { startedAt: same }), run('b', { startedAt: same })], cfg()), ['a']);
});

test('a single run, or no runs, supersedes nothing', () => {
  assert.deepEqual(supersededRuns([run(1)], cfg()), []);
  assert.deepEqual(supersededRuns([], cfg()), []);
});

test('an invalid timestamp names the run', () => {
  assert.throws(() => supersededRuns([run(1, { startedAt: 'yesterday' })], cfg()), /run 1: startedAt/);
});

test('executeCancels cancels each id, continues after a failure and reports it', async () => {
  const seen = [];
  const lines = [];
  const log = createLogger({ repo: 't', component: 'c', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const result = await executeCancels([1, 2, 3], async (id) => { seen.push(id); if (id === 2) throw new Error('already finished'); }, log);
  assert.deepEqual(seen, [1, 2, 3]);
  assert.deepEqual(result, { cancelled: [1, 3], failed: [2] });
  assert.ok(lines.some((l) => l.event === 'plan-cancel.cancel.fail' && /run 2: already finished/.test(l.message)));
});
