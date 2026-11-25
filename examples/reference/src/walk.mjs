// Walking skeleton: every port touched once, in the order a real flow uses them.
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { MemoryWorkTracker, MemorySourceControl, MemoryChangeReview, MemoryNotifier } from '@shipseat/hub/memory';

export async function walk({ log, providers }) {
  const { tracker, scm, review, notifier } = providers;

  const item = await log.action('item.create', () => tracker.createItem({ title: 'Example work item', labels: ['ready'] }));

  const claim = await log.action('item.claim', () => tracker.claim(item.id, 'agent-a'));
  if (!claim.ok) throw new Error('claim lost');
  const loser = await tracker.claim(item.id, 'agent-b');
  log.info('item.claim.contested', `second claimant ok=${loser.ok}`);

  const branch = `work/${item.id}`;
  await scm.createBranch(branch, 'main');
  await scm.commitFiles(branch, [{ op: 'upsert', path: 'example.txt', content: 'hello' }], 'add example');

  const change = await log.action('change.open', () => review.openChange({ head: branch, base: 'main', title: item.title }));
  await review.submitReview(change.id, { sha: change.headSha, verdict: 'approve', reviewer: 'reviewer-1' });

  const fresh = await review.getChange(change.id);
  if (fresh.currentReviews.filter((r) => r.verdict === 'approve').length < 1) throw new Error('no approval on current head');
  await log.action('change.merge', () => review.merge(change.id, { sha: fresh.headSha }));

  await tracker.updateItem(item.id, { state: 'delivered' });
  await notifier.notify({ channel: 'demo', text: `item ${item.id} delivered` });
  return { itemId: item.id, merged: true };
}

export function memoryProviders() {
  const scm = new MemorySourceControl();
  return { tracker: new MemoryWorkTracker(), scm, review: new MemoryChangeReview(scm), notifier: new MemoryNotifier() };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dir = process.env.SHIPSEAT_LOG_DIR;
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'reference', component: 'reference.walk', runId: process.env.SHIPSEAT_RUN_ID, file: dir && join(dir, 'reference-walk.jsonl') });
  await walk({ log, providers: memoryProviders() }).catch(() => { process.exitCode = 1; });
}
