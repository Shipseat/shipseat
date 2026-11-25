// Shared test setup: a made-up shop change on in-memory providers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { MemorySourceControl, MemoryChangeReview, MemoryNotifier, MemoryStatusStore } from '@shipseat/hub/memory';
import { validateConfig } from '../src/config.mjs';
import { ScriptedObserver } from '../src/observe.mjs';

export function memoryLog() {
  const lines = [];
  const log = createLogger({ repo: 'shop', component: 'pr-autopilot-test', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  return { log, lines, events: () => lines.map((l) => l.event) };
}

/** A config for tests: valid, with a stop file inside a fresh temp dir. */
export function testConfig(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-autopilot-'));
  const { config, errors } = validateConfig({
    authorIdentity: 'author-bot', reviewerIdentity: 'review-bot', mergerIdentity: 'merge-bot',
    fixer: { command: 'fixer-stub' }, stopFile: join(dir, 'stop'), ...overrides,
  });
  if (errors.length) throw new Error(`bad test config: ${errors.join('; ')}`);
  return { config, dir };
}

/** One open change on a feature branch, with counters on merge calls. */
export async function makeWorld(overrides = {}, { files = ['src/cart.txt'], checks = 'passing', merge = true } = {}) {
  const { config, dir } = testConfig(overrides);
  const scm = new MemorySourceControl();
  await scm.createBranch('feature/cart', 'main');
  await scm.commitFiles('feature/cart', [{ op: 'upsert', path: 'src/cart.txt', content: 'v1' }], 'add cart');
  const review = new MemoryChangeReview(scm);
  const change = await review.openChange({ head: 'feature/cart', base: 'main', title: 'Add cart' });
  const calls = { merge: 0 };
  const changeReview = {
    getChange: (id) => review.getChange(id),
    openChange: (a) => review.openChange(a),
    submitReview: (id, a) => review.submitReview(id, a),
    setLabels: (id, l) => review.setLabels(id, l),
  };
  if (merge) changeReview.merge = (id, a) => { calls.merge += 1; return review.merge(id, a); };
  const observer = new ScriptedObserver({ checks, files });
  observer.set(change.id, {});
  const notifier = new MemoryNotifier();
  const statusStore = new MemoryStatusStore();
  const providers = { changeReview, notifier, statusStore, observer };
  const { log, lines } = memoryLog();
  const push = async (content = String(Math.random())) => {
    await scm.commitFiles('feature/cart', [{ op: 'upsert', path: 'src/cart.txt', content }], 'update cart');
    return (await review.getChange(change.id)).headSha;
  };
  const review_ = async (verdict, reviewer = 'review-bot') => review.submitReview(change.id, { sha: (await review.getChange(change.id)).headSha, verdict, reviewer });
  return { config, dir, scm, review, changeId: change.id, calls, observer, notifier, statusStore, providers, log, lines, push, submit: review_, view: () => review.getChange(change.id) };
}
