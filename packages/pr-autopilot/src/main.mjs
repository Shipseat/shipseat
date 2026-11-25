// Public API, and the entry point for `shipseat run pr-autopilot example`:
// walks one change through fix, review and merge twice with in-memory providers, once with
// auto-merge off (the default) and once with it on.
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { MemorySourceControl, MemoryChangeReview, MemoryNotifier, MemoryStatusStore } from '@shipseat/hub/memory';
import { validateConfig } from './config.mjs';
import { ScriptedObserver } from './observe.mjs';
import { runStep } from './step.mjs';

export { DEFAULTS, validateConfig, loadConfig } from './config.mjs';
export { decide, initialState, evaluateGate, approvalsFor, assertObservation, PHASES } from './decide.mjs';
export { observe, ScriptedObserver } from './observe.mjs';
export { runStep, runWatch, loadState } from './step.mjs';
export { runFixerCommand, buildFixerEnv } from './fixer.mjs';
export { globToRegExp, matchesAny } from './glob.mjs';

async function scenario({ log, autoMerge }) {
  const scm = new MemorySourceControl();
  await scm.createBranch('feature/cart', 'main');
  await scm.commitFiles('feature/cart', [{ op: 'upsert', path: 'src/cart.txt', content: 'v1' }], 'add cart');
  const review = new MemoryChangeReview(scm);
  const change = await review.openChange({ head: 'feature/cart', base: 'main', title: 'Add cart' });
  const observer = new ScriptedObserver({ checks: 'failing', files: ['src/cart.txt'] });
  observer.set(change.id, {});
  const providers = { changeReview: review, notifier: new MemoryNotifier(), statusStore: new MemoryStatusStore(), observer };
  const { config } = validateConfig({ autoMerge, authorIdentity: 'author-bot', reviewerIdentity: 'review-bot', mergerIdentity: 'merge-bot', fixer: { command: 'example-fixer' }, stopFile: join(process.cwd(), 'pr-autopilot-example.stop') });
  // Stands in for the real fixer process: pushes a fix and lets the checks start again.
  const runFixer = async () => {
    await scm.commitFiles('feature/cart', [{ op: 'upsert', path: 'src/cart.txt', content: 'v2' }], 'fix cart');
    observer.set(change.id, { checks: 'pending' });
    return { ok: true, exitCode: 0, timedOut: false, output: '' };
  };
  const step = () => runStep({ id: change.id, config, providers, log, execute: true, runFixer });

  await step(); // failing checks: runs the fixer
  observer.set(change.id, { checks: 'passing' });
  await step(); // passing checks, no review: requests one
  const head = (await review.getChange(change.id)).headSha;
  await review.submitReview(change.id, { sha: head, verdict: 'approve', reviewer: 'review-bot' });
  const last = await step(); // approved: ready to merge, and merged only when autoMerge is on
  return { autoMerge, phase: last.phase, merged: (await review.getChange(change.id)).state === 'merged' };
}

/**
 * Run the example.
 * @param {{log: object}} ctx
 * @returns {Promise<{default: object, autoMerge: object}>}
 */
export async function run({ log }) {
  return log.action('pr-autopilot.example', async () => ({
    default: await scenario({ log, autoMerge: false }),
    autoMerge: await scenario({ log, autoMerge: true }),
  }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'pr-autopilot', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'pr-autopilot.jsonl') });
  await run({ log }).catch(() => { process.exitCode = 1; });
}
