// Shared test fixtures: a capturing logger, scripted reviewers and an in-memory change store.
import { createLogger } from '@shipseat/log';
import { MemoryLlm, MemorySourceControl, MemoryChangeReview } from '@shipseat/hub/memory';
import { resolveConfig } from '../src/config.mjs';

export function capture() {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'review-panel', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  return { log, lines };
}

export const verdictOf = (verdict = 'approve', findings = [], summary = 'ok') => ({ verdict, summary, findings });
export const blocker = (message = 'must not ship') => ({ severity: 'blocker', file: 'orders/total.js', line: 3, message });

/** Config with reviewers r1..rN on providers p1..pN. */
export function configFor(n, extra = {}) {
  const reviewers = Array.from({ length: n }, (_, i) => ({ id: `r${i + 1}`, provider: `p${i + 1}`, model: `m${i + 1}` }));
  return resolveConfig({ reviewers, ...extra });
}

/** llm providers p1..pN, each answering with the given respond function or output. */
export function llms(...responders) {
  const llm = {};
  responders.forEach((r, i) => { llm[`p${i + 1}`] = new MemoryLlm(typeof r === 'function' ? r : () => r); });
  return llm;
}

/** A change store with one open change whose head is the returned sha. */
export async function store() {
  const sourceControl = new MemorySourceControl();
  await sourceControl.createBranch('feature', 'main');
  const headSha = await sourceControl.commitFiles('feature', [{ op: 'upsert', path: 'orders/total.js', content: 'v1' }], 'change');
  const changeReview = new MemoryChangeReview(sourceControl);
  const change = await changeReview.openChange({ head: 'feature', base: 'main', title: 'Apply a discount code' });
  return { sourceControl, changeReview, changeId: change.id, headSha };
}

export const DIFF = 'diff --git a/orders/total.js b/orders/total.js\n+const discount = order.discountPercent ?? 0;\n';
