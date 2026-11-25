// Example providers module: in-memory providers seeded with one made-up shop order. Real use returns real providers.
import { mkdirSync } from 'node:fs';
import { MemoryChangeReview, MemoryNotifier, MemorySourceControl, MemoryStatusStore, MemoryWorkTracker } from '@shipseat/hub/memory';

export async function createProviders({ config }) {
  mkdirSync(config.repoDir, { recursive: true });
  const workTracker = new MemoryWorkTracker();
  await workTracker.createItem({ title: 'Pack order 1042 for the customer', labels: [config.claimLabel] });
  const sourceControl = new MemorySourceControl({ base: config.baseBranch });
  return { workTracker, sourceControl, changeReview: new MemoryChangeReview(sourceControl), notifier: new MemoryNotifier(), statusStore: new MemoryStatusStore() };
}
