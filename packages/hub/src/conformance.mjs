// Conformance suites. A provider author calls:
//   defineConformance('workTracker', () => new MyTracker(), { capabilities: ['atomic-claim'] })
// inside a node:test file. Factories must return a fresh, empty instance each call.
// Some ports need a harness object: { impl, ...fixtures } (documented per port below).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { assertShape, ProviderError } from './ports.mjs';

const rejectsKind = (p, kind) => assert.rejects(p, (e) => e instanceof ProviderError && e.kind === kind, `expected ProviderError ${kind}`);
const unwrap = async (f) => { const h = await f(); return h?.impl ? h : { impl: h }; };

const suites = {
  async workTracker(make, caps) {
    test('create, get, list by label and state', async () => {
      const { impl } = await unwrap(make);
      const a = await impl.createItem({ title: 'a', labels: ['x'] });
      await impl.createItem({ title: 'b', labels: ['y'] });
      assert.equal(a.state, 'open');
      assert.equal((await impl.getItem(a.id)).title, 'a');
      assert.deepEqual((await impl.listItems({ labels: ['x'] })).map((i) => i.title), ['a']);
      assert.equal((await impl.listItems({ state: 'open' })).length, 2);
    });
    test('unknown item is not-found', async () => {
      const { impl } = await unwrap(make);
      await rejectsKind(impl.getItem('nope'), 'not-found');
    });
    test('update rejects an unknown state', async () => {
      const { impl } = await unwrap(make);
      const a = await impl.createItem({ title: 'a' });
      await rejectsKind(impl.updateItem(a.id, { state: 'weird' }), 'fatal');
    });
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
      test('only the owner can release; then it can be claimed again', async () => {
        const { impl } = await unwrap(make);
        const a = await impl.createItem({ title: 'a' });
        await impl.claim(a.id, 'one');
        await rejectsKind(impl.release(a.id, 'two'), 'conflict');
        await impl.release(a.id, 'one');
        assert.equal((await impl.claim(a.id, 'two')).ok, true);
      });
    }
  },

  // harness: { impl, base } where base is an existing branch
  async sourceControl(make) {
    test('branch, commit, diff, ref moves', async () => {
      const { impl, base } = await unwrap(make);
      const before = await impl.getRef(base);
      await impl.createBranch('feature', base);
      const sha = await impl.commitFiles('feature', { 'new.txt': 'x' }, 'add');
      assert.notEqual(sha, before);
      assert.equal(await impl.getRef('feature'), sha);
      assert.equal(await impl.getRef(base), before);
      assert.match(await impl.diff(base, 'feature'), /new\.txt/);
    });
    test('duplicate branch is a conflict, missing ref is not-found', async () => {
      const { impl, base } = await unwrap(make);
      await impl.createBranch('f', base);
      await rejectsKind(impl.createBranch('f', base), 'conflict');
      await rejectsKind(impl.getRef('nope'), 'not-found');
    });
  },

  // harness: { impl, base, head, push() } ; head and base exist, push() adds a commit on head and returns its sha
  async changeReview(make, caps) {
    test('review is bound to the head commit; stale review is rejected', async () => {
      const { impl, base, head, push } = await unwrap(make);
      const c = await impl.openChange({ head, base, title: 't' });
      await impl.submitReview(c.id, { sha: c.headSha, verdict: 'approve', reviewer: 'r1' });
      assert.equal((await impl.getChange(c.id)).currentReviews.length, 1);
      await push();
      assert.equal((await impl.getChange(c.id)).currentReviews.length, 0, 'old review no longer counts');
      await rejectsKind(impl.submitReview(c.id, { sha: c.headSha, verdict: 'approve', reviewer: 'r1' }), 'stale');
    });
    test('labels are replaced as a set', async () => {
      const { impl, base, head } = await unwrap(make);
      const c = await impl.openChange({ head, base, title: 't' });
      await impl.setLabels(c.id, ['a', 'b']);
      await impl.setLabels(c.id, ['b']);
      assert.deepEqual((await impl.getChange(c.id)).labels, ['b']);
    });
    if (caps.includes('merge')) {
      test('merge needs the exact head sha; draft cannot merge; merged cannot merge twice', async () => {
        const { impl, base, head, push } = await unwrap(make);
        const d = await impl.openChange({ head, base, title: 'd', draft: true });
        await rejectsKind(impl.merge(d.id, { sha: d.headSha }), 'conflict');
        const c = await impl.openChange({ head, base, title: 'c' });
        const old = c.headSha;
        const fresh = await push();
        await rejectsKind(impl.merge(c.id, { sha: old }), 'stale');
        await impl.merge(c.id, { sha: fresh });
        assert.equal((await impl.getChange(c.id)).state, 'merged');
        await rejectsKind(impl.merge(c.id, { sha: fresh }), 'conflict');
      });
    }
  },

  async notifier(make) {
    test('notify returns an id; empty text is rejected', async () => {
      const { impl } = await unwrap(make);
      assert.ok((await impl.notify({ channel: 'c', text: 'hi' })).id);
      await rejectsKind(impl.notify({ channel: 'c', text: '' }), 'fatal');
    });
  },

  // harness: { impl, respondWith(value) } so the suite can script the model output
  async llm(make) {
    test('valid output passes through with usage', async () => {
      const { impl, respondWith } = await unwrap(make);
      respondWith({ verdict: 'approve' });
      const r = await impl.complete({ messages: ['x'], validate: (o) => ({ ok: o.verdict === 'approve' }) });
      assert.equal(r.output.verdict, 'approve');
      assert.equal(typeof r.usage.inputTokens, 'number');
    });
    test('output that fails validation is invalid-output, never a result', async () => {
      const { impl, respondWith } = await unwrap(make);
      respondWith({ nonsense: true });
      await rejectsKind(impl.complete({ messages: ['x'], validate: () => ({ ok: false, errors: ['bad'] }) }), 'invalid-output');
    });
    test('an aborted signal is cancelled', async () => {
      const { impl } = await unwrap(make);
      const ac = new AbortController(); ac.abort();
      await rejectsKind(impl.complete({ messages: ['x'], signal: ac.signal }), 'cancelled');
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
    });
    test('values are copied, not shared', async () => {
      const { impl } = await unwrap(make);
      const v = { a: 1 };
      await impl.put('k', v); v.a = 9;
      assert.equal((await impl.get('k')).value.a, 1);
    });
    test('list filters by prefix, sorted', async () => {
      const { impl } = await unwrap(make);
      await impl.put('b/2', 1); await impl.put('b/1', 1); await impl.put('a/1', 1);
      assert.deepEqual(await impl.list('b/'), ['b/1', 'b/2']);
    });
  },

  async compute(make) {
    test('provision, health, destroy', async () => {
      const { impl } = await unwrap(make);
      await impl.provision({ name: 'n' });
      assert.equal((await impl.health('n')).healthy, true);
      await impl.destroy('n');
      await rejectsKind(impl.health('n'), 'not-found');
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
    await suites[port](make, capabilities);
  });
}
