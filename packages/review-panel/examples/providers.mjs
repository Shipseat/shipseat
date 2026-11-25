// Example providers module: two scripted in-memory reviewers and an in-memory change store.
// A real module would return clients for your model vendors and your code host instead.
import { MemoryLlm, MemorySourceControl, MemoryChangeReview } from '@shipseat/hub/memory';

const approve = (summary, findings = []) => () => ({ verdict: 'approve', summary, findings });

/** Build the providers the CLI commands need. Change "1" exists at commit c000002. */
export async function createProviders() {
  const sourceControl = new MemorySourceControl();
  await sourceControl.createBranch('feature', 'main');
  await sourceControl.commitFiles('feature', [{ op: 'upsert', path: 'orders/total.js', content: 'export const total = 0;' }], 'apply discount');
  const changeReview = new MemoryChangeReview(sourceControl);
  await changeReview.openChange({ head: 'feature', base: 'main', title: 'Apply a discount code to an order' });
  return {
    llm: {
      alpha: new MemoryLlm(approve('The total is computed correctly.')),
      beta: new MemoryLlm(approve('No security concern found.', [{ severity: 'nit', file: 'orders/total.js', line: 3, message: 'Name the discount constant.' }])),
    },
    changeReview,
    sourceControl,
  };
}
