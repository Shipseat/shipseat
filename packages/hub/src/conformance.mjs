// Conformance suites. A provider author calls, inside a node:test file:
//   defineConformance('workTracker', () => new MyTracker(), { capabilities: ['atomic-claim', 'labels'] })
// Factories must return a fresh, empty instance on every call. Some ports need a harness object
// { impl, ...fixtures }; the fixtures are documented per port below.
// Errors are matched by their serializable shape (name + kind), not by class identity.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { assertShape, isProviderError } from './ports.mjs';

const rejectsKind = (p, kind) => assert.rejects(p, (e) => isProviderError(e, kind), `expected ProviderError kind=${kind}`);
const unwrap = async (f) => { const h = await f(); return h?.impl ? h : { impl: h }; };

const suites = {
  async workTracker(make, caps) {
    test('create, get, list by label and state; items carry a revision', async () => {
      const { impl } = await unwrap(make);
      const a = await impl.createItem({ title: 'a', labels: ['x'] });
      await impl.createItem({ title: 'b', labels: ['y'] });
      assert.equal(a.state, 'open');
      assert.equal(typeof a.revision, 'number');
      assert.equal((await impl.getItem(a.id)).title, 'a');
      assert.deepEqual((await impl.listItems({ labels: ['x'] })).items.map((i) => i.title), ['a']);
      assert.equal((await impl.listItems({ state: 'open' })).items.length, 2);
    });
    test('list pages with a cursor and a stable order', async () => {
      const { impl } = await unwrap(make);
      for (const t of ['1', '2', '3']) await impl.createItem({ title: t });
      const p1 = await impl.listItems({ limit: 2 });
      assert.deepEqual(p1.items.map((i) => i.title), ['1', '2']);
      assert.ok(p1.nextCursor);
      const p2 = await impl.listItems({ limit: 2, cursor: p1.nextCursor });
      assert.deepEqual(p2.items.map((i) => i.title), ['3']);
      assert.equal(p2.nextCursor, null);
    });
    test('missing item is not-found for every method; bad input is invalid-argument', async () => {
      const { impl } = await unwrap(make);
      await rejectsKind(impl.getItem('nope'), 'not-found');
      await rejectsKind(impl.updateItem('nope', { title: 'x' }), 'not-found');
      await rejectsKind(impl.addComment('nope', 'x'), 'not-found');
      await rejectsKind(impl.createItem({ title: '' }), 'invalid-argument');
      const a = await impl.createItem({ title: 'a' });
      await rejectsKind(impl.updateItem(a.id, { state: 'weird' }), 'invalid-argument');
    });
    test('update changes fields and bumps the revision; stale expectedRevision is rejected', async () => {
      const { impl } = await unwrap(make);
      const a = await impl.createItem({ title: 'a' });
      const b = await impl.updateItem(a.id, { title: 'a2' }, { expectedRevision: a.revision });
      assert.equal(b.title, 'a2');
      assert.ok(b.revision > a.revision);
      await rejectsKind(impl.updateItem(a.id, { title: 'a3' }, { expectedRevision: a.revision }), 'stale');
      assert.equal((await impl.getItem(a.id)).title, 'a2');
    });
    test('comments are returned with an id and kept', async () => {
      const { impl } = await unwrap(make);
      const a = await impl.createItem({ title: 'a' });
      const c = await impl.addComment(a.id, 'hello');
      assert.ok(c.id);
      assert.equal((await impl.getItem(a.id)).comments.length, 1);
    });
    test('returned items are copies', async () => {
      const { impl } = await unwrap(make);
      const a = await impl.createItem({ title: 'a', labels: ['x'] });
      a.labels.push('hack');
      assert.deepEqual((await impl.getItem(a.id)).labels, ['x']);
    });
    if (caps.includes('labels')) {
      test('addLabels and removeLabels are atomic set operations', async () => {
        const { impl } = await unwrap(make);
        const a = await impl.createItem({ title: 'a', labels: ['x'] });
        await Promise.all([impl.addLabels(a.id, ['y']), impl.addLabels(a.id, ['z', 'y'])]);
        assert.deepEqual((await impl.getItem(a.id)).labels.sort(), ['x', 'y', 'z']);
        await impl.removeLabels(a.id, ['x', 'nope']);
        assert.deepEqual((await impl.getItem(a.id)).labels.sort(), ['y', 'z']);
      });
    }
    if (caps.includes('atomic-claim')) {
      test('two concurrent claims: exactly one wins', async () => {
        const { impl } = await unwrap(make);
        const a = await impl.createItem({ title: 'a' });
        const res = await Promise.all([impl.claim(a.id, 'one'), impl.claim(a.id, 'two')]);
        assert.equal(res.filter((r) => r.ok).length, 1);
        const winner = res.find((r) => r.ok).owner;
        assert.equal((await impl.getItem(a.id)).owner, winner);
        assert.equal(res.find((r) => !r.ok).owner, winner);
      });
      test('only the owner can release; then it can be claimed again; missing item is not-found', async () => {
        const { impl } = await unwrap(make);
        const a = await impl.createItem({ title: 'a' });
        await impl.claim(a.id, 'one');
        await rejectsKind(impl.release(a.id, 'two'), 'conflict');
        await impl.release(a.id, 'one');
        assert.equal((await impl.claim(a.id, 'two')).ok, true);
        await rejectsKind(impl.claim('nope', 'one'), 'not-found');
        await rejectsKind(impl.release('nope', 'one'), 'not-found');
      });
    }
  },

  // harness: { impl, base } where base is an existing branch
  async sourceControl(make) {
    test('branch, commit, diff; refs move only for the branch committed to', async () => {
      const { impl, base } = await unwrap(make);
      const before = await impl.getRef(base);
      await impl.createBranch('feature', base);
      const sha = await impl.commitFiles('feature', [{ op: 'upsert', path: 'dir/new.txt', content: 'x' }], 'add');
      assert.notEqual(sha, before);
      assert.equal(await impl.getRef('feature'), sha);
      assert.equal(await impl.getRef(sha), sha, 'a commit sha resolves to itself');
      assert.equal(await impl.getRef(base), before);
      assert.equal(await impl.diff(base, 'feature'), 'A dir/new.txt');
    });
    test('modify and delete show in the diff; deleting a missing file is not-found', async () => {
      const { impl, base } = await unwrap(make);
      await impl.createBranch('f', base);
      await impl.commitFiles('f', [{ op: 'upsert', path: 'a.txt', content: '1' }], 'a');
      await impl.createBranch('g', 'f');
      await impl.commitFiles('g', [{ op: 'upsert', path: 'a.txt', content: '2' }], 'mod');
      assert.equal(await impl.diff('f', 'g'), 'M a.txt');
      await impl.commitFiles('g', [{ op: 'delete', path: 'a.txt' }], 'del');
      assert.equal(await impl.diff('f', 'g'), 'D a.txt');
      await rejectsKind(impl.commitFiles('g', [{ op: 'delete', path: 'a.txt' }], 'again'), 'not-found');
    });
    test('unsafe paths, empty changes and unknown ops are invalid-argument', async () => {
      const { impl, base } = await unwrap(make);
      await impl.createBranch('f', base);
      for (const path of ['../x', '/abs', 'a\\b', 'a//b', '']) await rejectsKind(impl.commitFiles('f', [{ op: 'upsert', path, content: '' }], 'm'), 'invalid-argument');
      await rejectsKind(impl.commitFiles('f', [], 'm'), 'invalid-argument');
      await rejectsKind(impl.commitFiles('f', [{ op: 'rename', path: 'a' }], 'm'), 'invalid-argument');
    });
    test('expectedHead guards against lost updates: of two writers from the same head only one wins', async () => {
      const { impl, base } = await unwrap(make);
      await impl.createBranch('f', base);
      const head = await impl.getRef('f');
      const res = await Promise.allSettled([
        impl.commitFiles('f', [{ op: 'upsert', path: 'a', content: '1' }], 'one', { expectedHead: head }),
        impl.commitFiles('f', [{ op: 'upsert', path: 'b', content: '2' }], 'two', { expectedHead: head }),
      ]);
      assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
      assert.ok(isProviderError(res.find((r) => r.status === 'rejected').reason, 'stale'));
    });
    test('updateRef is conditional; duplicate branch is conflict; missing ref is not-found', async () => {
      const { impl, base } = await unwrap(make);
      await impl.createBranch('f', base);
      const old = await impl.getRef('f');
      const next = await impl.commitFiles('f', [{ op: 'upsert', path: 'a', content: '1' }], 'm');
      await rejectsKind(impl.updateRef(base, next, { expectedHead: 'not-the-head' }), 'stale');
      await impl.updateRef(base, next, { expectedHead: await impl.getRef(base) });
      assert.equal(await impl.getRef(base), next);
      assert.notEqual(old, next);
      await rejectsKind(impl.createBranch('f', base), 'conflict');
      await rejectsKind(impl.getRef('nope'), 'not-found');
      await rejectsKind(impl.commitFiles('nope', [{ op: 'upsert', path: 'a', content: '' }], 'm'), 'not-found');
    });
  },

  // harness: { impl, base, head, push() } ; head and base exist, push() adds a commit on head and returns its sha
  async changeReview(make, caps) {
    test('review is bound to the head commit; stale review is rejected', async () => {
      const { impl, base, head, push } = await unwrap(make);
      const c = await impl.openChange({ head, base, title: 't' });
      const r = await impl.submitReview(c.id, { sha: c.headSha, verdict: 'approve', reviewer: 'r1' });
      assert.ok(r.id);
      assert.equal((await impl.getChange(c.id)).currentReviews.length, 1);
      await push();
      assert.equal((await impl.getChange(c.id)).currentReviews.length, 0, 'old review no longer counts');
      await rejectsKind(impl.submitReview(c.id, { sha: c.headSha, verdict: 'approve', reviewer: 'r1' }), 'stale');
    });
    test('bad verdict, missing reviewer, missing change are rejected with the right kind', async () => {
      const { impl, base, head } = await unwrap(make);
      const c = await impl.openChange({ head, base, title: 't' });
      await rejectsKind(impl.submitReview(c.id, { sha: c.headSha, verdict: 'lgtm', reviewer: 'r' }), 'invalid-argument');
      await rejectsKind(impl.submitReview(c.id, { sha: c.headSha, verdict: 'approve' }), 'invalid-argument');
      await rejectsKind(impl.getChange('nope'), 'not-found');
      await rejectsKind(impl.openChange({ head: 'nope', base, title: 't' }), 'not-found');
    });
    test('labels are replaced as a set', async () => {
      const { impl, base, head } = await unwrap(make);
      const c = await impl.openChange({ head, base, title: 't' });
      await impl.setLabels(c.id, ['a', 'b']);
      await impl.setLabels(c.id, ['b']);
      assert.deepEqual((await impl.getChange(c.id)).labels, ['b']);
    });
    if (caps.includes('merge')) {
      test('merge needs the exact head sha; draft cannot merge; a merged change cannot merge or take reviews again', async () => {
        const { impl, base, head, push, baseHead } = await unwrap(make);
        const d = await impl.openChange({ head, base, title: 'd', draft: true });
        await rejectsKind(impl.merge(d.id, { sha: d.headSha }), 'conflict');
        const c = await impl.openChange({ head, base, title: 'c' });
        const old = c.headSha;
        const fresh = await push();
        await rejectsKind(impl.merge(c.id, { sha: old }), 'stale');
        const res = await impl.merge(c.id, { sha: fresh });
        assert.equal(res.mergedSha, fresh);
        assert.equal((await impl.getChange(c.id)).state, 'merged');
        if (baseHead) assert.equal(await baseHead(), fresh, 'the base moved to the merged commit');
        await rejectsKind(impl.merge(c.id, { sha: fresh }), 'conflict');
        await rejectsKind(impl.submitReview(c.id, { sha: fresh, verdict: 'approve', reviewer: 'r' }), 'conflict');
      });
    }
  },

  async notifier(make) {
    test('notify returns an id; empty text or channel is invalid-argument', async () => {
      const { impl } = await unwrap(make);
      const a = await impl.notify({ channel: 'c', text: 'hi' });
      const b = await impl.notify({ channel: 'c', text: 'hi' });
      assert.ok(a.id && b.id && a.id !== b.id);
      await rejectsKind(impl.notify({ channel: 'c', text: '' }), 'invalid-argument');
      await rejectsKind(impl.notify({ text: 'x' }), 'invalid-argument');
    });
  },

  // harness: { impl, respondWith(value) } so the suite can script the model output
  async llm(make) {
    test('valid output passes through; usage fields exist (numbers, or null when not measured)', async () => {
      const { impl, respondWith } = await unwrap(make);
      respondWith({ verdict: 'approve' });
      const r = await impl.complete({ messages: ['x'], validate: (o) => ({ ok: o.verdict === 'approve' }) });
      assert.equal(r.output.verdict, 'approve');
      for (const k of ['inputTokens', 'outputTokens']) assert.ok(r.usage[k] === null || typeof r.usage[k] === 'number');
    });
    test('output that fails validation is invalid-output, never a result', async () => {
      const { impl, respondWith } = await unwrap(make);
      respondWith({ nonsense: true });
      await rejectsKind(impl.complete({ messages: ['x'], validate: () => ({ ok: false, errors: ['bad'] }) }), 'invalid-output');
      await rejectsKind(impl.complete({ messages: ['x'], validate: () => undefined }), 'invalid-output');
    });
    test('an already-aborted signal is cancelled', async () => {
      const { impl } = await unwrap(make);
      const ac = new AbortController(); ac.abort();
      await rejectsKind(impl.complete({ messages: ['x'], signal: ac.signal }), 'cancelled');
    });
    test('aborting during the call is cancelled', async () => {
      const { impl, respondWith } = await unwrap(make);
      respondWith(new Promise(() => {})); // never answers
      const ac = new AbortController();
      const p = impl.complete({ messages: ['x'], signal: ac.signal });
      ac.abort();
      await rejectsKind(p, 'cancelled');
    });
  },

  async statusStore(make) {
    test('put bumps version; expectedVersion mismatch is a conflict', async () => {
      const { impl } = await unwrap(make);
      assert.equal(await impl.get('k'), null);
      assert.equal((await impl.put('k', { a: 1 })).version, 1);
      assert.equal((await impl.put('k', { a: 2 }, { expectedVersion: 1 })).version, 2);
      await rejectsKind(impl.put('k', { a: 3 }, { expectedVersion: 1 }), 'conflict');
      assert.deepEqual((await impl.get('k')).value, { a: 2 });
      await rejectsKind(impl.put('', 1), 'invalid-argument');
    });
    test('two concurrent writers from the same version: one wins', async () => {
      const { impl } = await unwrap(make);
      await impl.put('k', 0);
      const res = await Promise.allSettled([impl.put('k', 1, { expectedVersion: 1 }), impl.put('k', 2, { expectedVersion: 1 })]);
      assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
    });
    test('values are copied on the way in and on the way out', async () => {
      const { impl } = await unwrap(make);
      const v = { a: 1 };
      await impl.put('k', v); v.a = 9;
      const got = await impl.get('k');
      assert.equal(got.value.a, 1);
      got.value.a = 5;
      assert.equal((await impl.get('k')).value.a, 1);
    });
    test('list filters by prefix, sorted, and pages', async () => {
      const { impl } = await unwrap(make);
      for (const k of ['b/2', 'b/1', 'a/1', 'b/3']) await impl.put(k, 1);
      assert.deepEqual((await impl.list('b/')).items, ['b/1', 'b/2', 'b/3']);
      const p = await impl.list('b/', { limit: 2 });
      assert.deepEqual(p.items, ['b/1', 'b/2']);
      assert.deepEqual((await impl.list('b/', { limit: 2, cursor: p.nextCursor })).items, ['b/3']);
    });
  },

  async compute(make) {
    test('provision, resize, health, destroy; duplicates conflict; destroy is idempotent', async () => {
      const { impl } = await unwrap(make);
      await impl.provision({ name: 'n' });
      await rejectsKind(impl.provision({ name: 'n' }), 'conflict');
      await impl.resize('n', 3);
      assert.equal((await impl.health('n')).healthy, true);
      await impl.destroy('n');
      await impl.destroy('n');
      await rejectsKind(impl.health('n'), 'not-found');
      await rejectsKind(impl.resize('n', 1), 'not-found');
    });
  },
};

export function defineConformance(port, make, { capabilities = [] } = {}) {
  if (!suites[port]) throw new Error(`no conformance suite for port ${port}`);
  describe(`conformance: ${port}`, async () => {
    test('has the port shape and every claimed capability', async () => {
      const { impl } = await unwrap(make);
      assertShape(port, impl, capabilities);
    });
    test('two fresh instances do not share state', async () => {
      const a = (await unwrap(make)).impl; const b = (await unwrap(make)).impl;
      assert.notEqual(a, b);
    });
    await suites[port](make, capabilities);
  });
}
