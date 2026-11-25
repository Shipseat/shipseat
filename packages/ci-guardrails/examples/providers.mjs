// Example providers module for `branch-watch --providers`. In-memory, so nothing survives the process.
// A real module returns your tracker, chat and store adapters instead.
import { MemoryWorkTracker, MemoryNotifier, MemoryStatusStore } from '@shipseat/hub/memory';

export function createProviders() {
  return { workTracker: new MemoryWorkTracker(), notifier: new MemoryNotifier(), statusStore: new MemoryStatusStore() };
}
