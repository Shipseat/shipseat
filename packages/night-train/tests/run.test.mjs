import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { run, plan } from '../src/train.mjs';
import { makeWorld, worker } from './helpers.mjs';

const go = (w, over = {}) => run({ config: w.config, providers: w.providers, log: w.log, execute: true, env: { NT_MODE: 'ok' }, ...over });
const mode = (m, extra = {}) => ({ NT_MODE: m, ...extra });

async function mainHead(w) { return w.sourceControl.getRef(w.config.baseBranch); }

test('dry run is the default: nothing is claimed, no status written', async () => {
  const w = await makeWorld();
  const r = await run({ config: w.config, providers: w.providers, log: w.log, env: mode('ok') });
  assert.equal(r.outcome, 'dry-run');
  assert.equal(r.code, 0);
  assert.equal((await w.workTracker.getItem('1')).state, 'open');
  assert.equal(await w.lastRun(), undefined);
  assert.ok(w.lines.some((l) => l.event === 'night-train.dry-run'));
});

test('plan reports the item and has no side effects', async () => {
  const w = await makeWorld();
  const p = await plan({ config: w.config, providers: w.providers });
  assert.deepEqual(p, { wouldRun: true, gate: null, reason: 'ready', itemId: '1' });
  assert.equal((await w.workTracker.getItem('1')).state, 'open');
  assert.equal(existsSync(w.config.lockFile), false);
});

test('worker success is delivered as a change; the protected branch is never written', async () => {
  const w = await makeWorld();
  const before = await mainHead(w);
  const r = await go(w);
  assert.equal(r.outcome, 'delivered');
  assert.equal(r.code, 0);
  assert.equal(await mainHead(w), before);
  assert.equal(await w.sourceControl.diff('main', 'night-train/1-1'), 'A notes/order-1.txt');
  const change = await w.changeReview.getChange('1');
  assert.equal(change.base, 'main');
  assert.equal(change.head, 'night-train/1-1');
  assert.deepEqual(change.labels, ['night-train']);
  assert.equal(change.state, 'open');
  const item = await w.workTracker.getItem('1');
  assert.equal(item.state, 'delivered');
  assert.match(item.comments[0].body, /change 1 on branch night-train\/1-1/);
  assert.equal(w.notifier.sent.length, 1);
  assert.equal(existsSync(w.config.lockFile), false);
  const last = await w.lastRun();
  assert.equal(last.outcome, 'delivered');
  assert.equal(last.itemId, '1');
  assert.ok(last.id && last.startedAt && last.endedAt);
});

test('a second run finds nothing to do and says so', async () => {
  const w = await makeWorld();
  await go(w);
  const r = await go(w);
  assert.equal(r.outcome, 'skipped');
  assert.match(r.reason, /^no-item/);
  assert.equal((await w.lastRun()).outcome, 'skipped');
});

test('gate: kill switch', async () => {
  const w = await makeWorld();
  writeFileSync(w.config.stopFile, '');
  const r = await go(w);
  assert.equal(r.code, 0);
  assert.match(r.reason, /^kill-switch: /);
  assert.equal((await w.workTracker.getItem('1')).state, 'open');
  assert.match((await w.lastRun()).reason, /kill-switch/);
});

test('gate: time window, including a window that wraps midnight', async () => {
  const w = await makeWorld({ config: { windowStart: '22:00', windowEnd: '06:00' } });
  const noon = new Date('2026-03-10T12:00:00Z');
  const r = await go(w, { now: noon });
  assert.match(r.reason, /^window: outside 22:00-06:00 UTC/);
  assert.equal(r.code, 0);
  assert.equal((await w.lastRun()).outcome, 'skipped');
  const late = await go(w, { now: new Date('2026-03-10T23:30:00Z') });
  assert.equal(late.outcome, 'delivered');
});

test('gate: lock held by a live run', async () => {
  const w = await makeWorld();
  writeFileSync(w.config.lockFile, JSON.stringify({ runId: 'other' }));
  const r = await go(w);
  assert.match(r.reason, /^lock: lock held/);
  assert.equal(r.code, 0);
  assert.equal(existsSync(w.config.lockFile), true, 'the other run lock is left alone');
  assert.equal((await w.workTracker.getItem('1')).state, 'open');
});

test('a stale lock is taken over and logged', async () => {
  const w = await makeWorld({ config: { lockStaleSeconds: 60 } });
  writeFileSync(w.config.lockFile, JSON.stringify({ runId: 'old' }));
  const old = new Date(Date.now() - 3600 * 1000);
  utimesSync(w.config.lockFile, old, old);
  const r = await go(w);
  assert.equal(r.outcome, 'delivered');
  assert.ok(w.lines.some((l) => l.event === 'night-train.lock.takeover'));
  assert.equal(existsSync(w.config.lockFile), false);
});

test('gate: quota above the limit, absent quota, and unreadable quota', async () => {
  const hot = await makeWorld({ providers: { getQuota: async () => ({ usedPercent: 91 }) } });
  const r = await go(hot);
  assert.match(r.reason, /^quota: quota used 91% is above 80%/);
  assert.equal((await hot.workTracker.getItem('1')).state, 'open');
  assert.equal((await hot.lastRun()).outcome, 'skipped');

  const ok = await makeWorld({ providers: { getQuota: async () => ({ usedPercent: 80 }) } });
  assert.equal((await go(ok)).outcome, 'delivered');

  const none = await makeWorld();
  assert.equal((await go(none)).outcome, 'delivered');

  const broken = await makeWorld({ providers: { getQuota: async () => { throw new Error('meter offline'); } } });
  const b = await go(broken);
  assert.match(b.reason, /quota unavailable: meter offline/);
  assert.equal(b.outcome, 'skipped');
});

test('gate: base branch missing', async () => {
  const w = await makeWorld({ config: { baseBranch: 'trunk', protectedBranches: ['trunk'] } });
  w.providers.sourceControl = (await makeWorld()).sourceControl; // only has "main"
  const r = await go(w);
  assert.match(r.reason, /^base: base branch trunk not readable/);
  assert.equal(r.code, 0);
});

test('gate: working tree not clean', async () => {
  const w = await makeWorld({ providers: { checkWorkingTree: async () => ({ clean: false, detail: '2 modified files' }) } });
  const r = await go(w);
  assert.match(r.reason, /^working-tree: working tree not clean: 2 modified files/);
  const ok = await makeWorld({ providers: { checkWorkingTree: async () => ({ clean: true }) } });
  assert.equal((await go(ok)).outcome, 'delivered');
});

test('gate: no claimable item', async () => {
  const w = await makeWorld({ items: [] });
  await w.workTracker.createItem({ title: 'unlabelled', labels: ['other'] });
  const r = await go(w);
  assert.match(r.reason, /^no-item: no open item labelled night-train/);
  assert.equal(r.code, 0);
});

test('claim conflict ends the run quietly', async () => {
  const w = await makeWorld();
  const t = w.workTracker;
  w.providers.workTracker = { listItems: (o) => t.listItems(o), getItem: (i) => t.getItem(i), createItem: (x) => t.createItem(x), updateItem: (i, p) => t.updateItem(i, p), addComment: (i, b) => t.addComment(i, b), claim: async () => ({ ok: false, owner: 'someone-else' }), release: (i, o) => t.release(i, o) };
  const r = await go(w);
  assert.equal(r.code, 0);
  assert.match(r.reason, /^claim-conflict: item 1/);
  assert.ok(w.lines.some((l) => l.event === 'night-train.claim.conflict'));
  assert.equal((await w.lastRun()).outcome, 'skipped');
});

test('a tracker without atomic-claim is refused unless allowUnsafeClaim is set', async () => {
  const mk = async (config) => {
    const w = await makeWorld({ config });
    const base = w.workTracker;
    w.providers.workTracker = { listItems: (o) => base.listItems(o), getItem: (i) => base.getItem(i), createItem: (x) => base.createItem(x), updateItem: (i, p, o) => base.updateItem(i, p, o), addComment: (i, b) => base.addComment(i, b) };
    return w;
  };
  const refused = await mk({});
  const r = await go(refused);
  assert.equal(r.outcome, 'refused');
  assert.equal(r.code, 1);
  assert.match(r.reason, /claim-capability: work tracker lacks atomic-claim/);
  assert.equal((await refused.workTracker.getItem('1')).state, 'open');
  assert.equal((await refused.lastRun()).outcome, 'refused');

  const unsafe = await mk({ allowUnsafeClaim: true });
  const u = await go(unsafe);
  assert.equal(u.outcome, 'delivered');
  assert.equal((await unsafe.workTracker.getItem('1')).state, 'delivered');
});

test('failed attempts are retried up to maxAttempts, then the item goes to needs-human with a structured comment', async () => {
  const w = await makeWorld({ config: { maxAttempts: 3 } });
  const before = await mainHead(w);
  for (const n of [1, 2]) {
    const r = await go(w, { env: mode('fail') });
    assert.equal(r.outcome, 'failed');
    assert.equal(r.code, 1);
    assert.match(r.reason, new RegExp(`worker: cannot parse the order \\(attempt ${n}\\)`));
    const item = await w.workTracker.getItem('1');
    assert.equal(item.state, 'open', 'claim released while attempts remain');
    assert.equal((await w.lastRun()).outcome, 'failed');
  }
  const last = await go(w, { env: mode('fail') });
  assert.equal(last.outcome, 'needs-human');
  const item = await w.workTracker.getItem('1');
  assert.equal(item.state, 'needs-human');
  assert.equal(item.comments.length, 1);
  const c = item.comments[0].body;
  assert.match(c, /stopped after 3 of 3 allowed attempts/);
  assert.match(c, /What failed: stage worker, attempt 3, branch night-train\/1-3/);
  assert.match(c, /Error: cannot parse the order \(attempt 3\)/);
  for (const n of [1, 2, 3]) {
    assert.match(c, new RegExp(`Attempt ${n} \\(worker\\): cannot parse the order \\(attempt ${n}\\)`));
    assert.match(c, new RegExp(`tried approach ${n}`));
  }
  assert.match(c, /Look next: /);
  assert.equal((await w.lastRun()).outcome, 'needs-human');
  assert.equal(w.notifier.sent.length, 3, 'every failure notifies');
  assert.equal(await mainHead(w), before);
  const after = await go(w);
  assert.equal(after.outcome, 'skipped', 'a needs-human item is not picked up again');
});

test('a report that is garbage, schema-invalid or missing is a failed attempt', async () => {
  for (const [m, text] of [['garbage', /report is not valid JSON/], ['badschema', /report invalid: .*summary/], ['none', /worker wrote no report file/]]) {
    const w = await makeWorld();
    const r = await go(w, { env: mode(m) });
    assert.equal(r.outcome, 'failed', m);
    assert.match(r.reason, text);
    assert.equal((await w.workTracker.getItem('1')).state, 'open');
  }
});

test('a worker that crashes reports the last error line', async () => {
  const w = await makeWorld();
  const r = await go(w, { env: mode('crash') });
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /worker: boom: order table missing/);
});

test('a worker that cannot start is a failed attempt naming the command', async () => {
  const w = await makeWorld({ config: { worker: worker({ command: 'night-train-no-such-program' }) } });
  const r = await go(w);
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /worker could not start/);
});

test('done with no files changed, or a path outside the repository, never delivers', async () => {
  const a = await makeWorld();
  assert.match((await go(a, { env: mode('nofiles') })).reason, /no files changed/);
  const b = await makeWorld();
  const r = await go(b, { env: mode('escape') });
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /escapes the repository: \.\.\/outside\.txt/);
  assert.equal(await b.sourceControl.diff('main', 'main'), '');
});

test('red verification blocks delivery', async () => {
  const w = await makeWorld({ config: { verifyCommands: [{ command: process.execPath, args: ['-e', 'process.stderr.write("lint: 3 errors\\n");process.exit(3)'] }] } });
  const before = await mainHead(w);
  const r = await go(w);
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /verify: verify failed \(.*exit 3\): lint: 3 errors/);
  await assert.rejects(() => w.changeReview.getChange('1'), /change 1/);
  assert.equal(await w.sourceControl.diff('main', 'night-train/1-1'), '');
  assert.equal((await w.workTracker.getItem('1')).state, 'open');
  assert.equal(await mainHead(w), before);
});

test('green verification commands all run', async () => {
  const w = await makeWorld();
  w.config.verifyCommands = [1, 2].map((n) => ({ command: process.execPath, args: ['-e', `require("fs").writeFileSync("v${n}.txt","1")`] }));
  assert.equal((await go(w)).outcome, 'delivered');
  assert.ok(existsSync(join(w.repoDir, 'v1.txt')) && existsSync(join(w.repoDir, 'v2.txt')), 'verify ran in the repository directory');
});

test('a worker that outlives its timeout is killed', async () => {
  const w = await makeWorld({ config: { worker: worker({ timeoutMs: 700 }) } });
  const r = await go(w, { env: mode('hang') });
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /worker timed out after 700ms and was killed/);
  const pid = Number(readFileSync(join(w.repoDir, 'worker.pid'), 'utf8'));
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) {
    try { process.kill(pid, 0); await new Promise((res) => setTimeout(res, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false, 'worker process is gone');
});

test('the worker only sees allowlisted environment variables', async () => {
  const w = await makeWorld({ config: { worker: worker({ env: ['NT_MODE', 'NT_ALLOWED'] }) } });
  const r = await go(w, { env: mode('env', { NT_ALLOWED: 'yes', SHOP_SECRET_TOKEN: 'hunter2', OTHER_VAR: 'x' }) });
  assert.equal(r.outcome, 'delivered');
  const keys = JSON.parse(readFileSync(join(w.repoDir, 'envdump.json'), 'utf8'));
  assert.ok(keys.includes('NT_ALLOWED'));
  assert.ok(keys.includes('NIGHT_TRAIN_TASK') && keys.includes('NIGHT_TRAIN_REPORT'));
  assert.ok(!keys.includes('SHOP_SECRET_TOKEN'));
  assert.ok(!keys.includes('OTHER_VAR'));
});

test('maxItemsPerRun above 1 delivers several items and stops at the first failure', async () => {
  const w = await makeWorld({ items: ['Pack order 1', 'Pack order 2', 'Pack order 3'], config: { maxItemsPerRun: 2 } });
  const r = await go(w);
  assert.deepEqual(r.items, ['1', '2']);
  assert.equal((await w.workTracker.getItem('3')).state, 'open');
  const f = await makeWorld({ items: ['a', 'b'], config: { maxItemsPerRun: 2 } });
  const fr = await go(f, { env: mode('fail') });
  assert.deepEqual(fr.items, ['1']);
  assert.equal(fr.outcome, 'failed');
});

test('the default is one item per run', async () => {
  const w = await makeWorld({ items: ['a', 'b'] });
  assert.deepEqual((await go(w)).items, ['1']);
});

test('quota is rechecked between items', async () => {
  const readings = [10, 95];
  const w = await makeWorld({ items: ['a', 'b'], config: { maxItemsPerRun: 2 }, providers: { getQuota: async () => ({ usedPercent: readings.shift() }) } });
  const r = await go(w);
  assert.deepEqual(r.items, ['1']);
  assert.match(r.reason, /quota/);
});

test('a notifier outage does not fail the run', async () => {
  const w = await makeWorld({ providers: { notifier: { notify: async () => { throw new Error('chat down'); } } } });
  assert.equal((await go(w)).outcome, 'delivered');
  assert.ok(w.lines.some((l) => l.event === 'night-train.notify.fail'));
});

test('an unwritable status store is an error exit', async () => {
  const w = await makeWorld({ providers: { statusStore: { get: async () => null, put: async () => { throw new Error('disk full'); } } } });
  const r = await go(w);
  assert.equal(r.code, 1);
  assert.ok(w.lines.some((l) => l.event === 'night-train.status.fail' && /disk full/.test(l.message)));
});

test('a retry after a failed attempt uses a new branch name', async () => {
  const w = await makeWorld();
  await go(w, { env: mode('fail') });
  const r = await go(w);
  assert.equal(r.outcome, 'delivered');
  assert.equal((await w.changeReview.getChange('1')).head, 'night-train/1-2');
});
