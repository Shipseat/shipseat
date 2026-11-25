import { defineConformance } from '../src/conformance.mjs';
import {
  MemoryWorkTracker, MemorySourceControl, MemoryChangeReview, MemoryNotifier, MemoryLlm, MemoryStatusStore, MemoryCompute,
} from '../src/memory/index.mjs';

defineConformance('workTracker', () => new MemoryWorkTracker(), { capabilities: ['atomic-claim', 'labels', 'comments'] });
defineConformance('sourceControl', () => ({ impl: new MemorySourceControl(), base: 'main' }));
defineConformance('changeReview', async () => {
  const sc = new MemorySourceControl();
  await sc.createBranch('work', 'main');
  await sc.commitFiles('work', { 'a.txt': '1' }, 'first');
  let n = 0;
  return { impl: new MemoryChangeReview(sc), base: 'main', head: 'work', push: () => sc.commitFiles('work', { 'a.txt': String(++n + 1) }, 'more') };
}, { capabilities: ['merge', 'draft'] });
defineConformance('notifier', () => new MemoryNotifier());
defineConformance('llm', () => {
  let out = { ok: true };
  return { impl: new MemoryLlm(() => out), respondWith: (v) => { out = v; } };
}, { capabilities: ['structured-output'] });
defineConformance('statusStore', () => new MemoryStatusStore());
defineConformance('compute', () => new MemoryCompute());
