// Public API, and the entry point for `shipseat run review-panel example`:
// two scripted reviewers examine one change, the panel approves and posts, then the head moves and the same review is rejected as stale.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { loadConfig } from './config.mjs';
import { submitPanel } from './panel.mjs';
import { createProviders } from '../examples/providers.mjs';

export { DEFAULTS, validateConfig, resolveConfig, loadConfig } from './config.mjs';
export { decide, RULES } from './decide.mjs';
export { validateVerdict } from './verdict.mjs';
export { redactText, buildPrompt, loadTemplate } from './prompt.mjs';
export { runPanel, submitPanel, formatReviewBody, validateChange } from './panel.mjs';

const examples = fileURLToPath(new URL('../examples/', import.meta.url));

/**
 * Run the bundled example with in-memory providers.
 * @param {{log: object}} ctx
 */
export async function run({ log }) {
  return log.action('review-panel.example', async () => {
    const config = loadConfig(join(examples, 'review-panel.config.json'));
    const providers = await createProviders();
    const change = { id: '1', headSha: 'c000002', title: 'Apply a discount code to an order' };
    const diff = 'diff --git a/orders/total.js b/orders/total.js\n+const discount = order.discountPercent ?? 0;\n';
    const first = await submitPanel({ change, diff, config, providers, log });
    await providers.sourceControl.commitFiles('feature', [{ op: 'upsert', path: 'orders/total.js', content: 'export const total = 1;' }], 'move the head');
    const second = await submitPanel({ change, diff, config, providers, log });
    return { decision: first.decision, posted: first.posted, staleOnMovedHead: second.stale };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'review-panel', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'review-panel.jsonl') });
  await run({ log }).catch(() => { process.exitCode = 1; });
}
