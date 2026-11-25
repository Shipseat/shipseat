// Example providers module for `--providers`. In-memory, so nothing survives the process.
// It seeds one change, id 1, with failing checks, so `step 1` has something to plan.
// A real module returns your change-review, chat and store adapters and an observer that reads your CI.
import { MemorySourceControl, MemoryChangeReview, MemoryNotifier, MemoryStatusStore } from '@shipseat/hub/memory';
import { ScriptedObserver } from '../src/observe.mjs';

export async function createProviders() {
  const scm = new MemorySourceControl();
  await scm.createBranch('feature/cart', 'main');
  await scm.commitFiles('feature/cart', [{ op: 'upsert', path: 'src/cart.txt', content: 'v1' }], 'add cart');
  const changeReview = new MemoryChangeReview(scm);
  await changeReview.openChange({ head: 'feature/cart', base: 'main', title: 'Add cart' });
  const observer = new ScriptedObserver({ checks: 'failing', files: ['src/cart.txt'] });
  observer.set('1', {});
  return { changeReview, notifier: new MemoryNotifier(), statusStore: new MemoryStatusStore(), observer };
}
