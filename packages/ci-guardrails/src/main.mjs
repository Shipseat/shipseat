// Public API, and the entry point for `shipseat run ci-guardrails example`:
// runs every guardrail once against the bundled example data, with in-memory providers.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { MemoryWorkTracker, MemoryNotifier, MemoryStatusStore } from '@shipseat/hub/memory';
import { loadConfig } from './config.mjs';
import { checkWorkflows } from './rules.mjs';
import { runBranchWatch, fileObservationSource } from './branch-watch.mjs';
import { supersededRuns } from './cancel.mjs';
import { readJson, validateMonitors } from './monitors.mjs';

export { DEFAULTS, resolveConfig, validateConfig, loadConfig } from './config.mjs';
export { parseYaml, UnsupportedYaml } from './yaml.mjs';
export { checkWorkflowText, checkWorkflows, RULES } from './rules.mjs';
export { evaluate, executeActions, runBranchWatch, fileObservationSource, assertObservation } from './branch-watch.mjs';
export { supersededRuns, executeCancels } from './cancel.mjs';
export { validateMonitors, probeAll } from './monitors.mjs';

const examples = fileURLToPath(new URL('../examples/', import.meta.url));

/**
 * Run each guardrail once on the example data.
 * @param {{log: object}} ctx
 */
export async function run({ log }) {
  return log.action('ci-guardrails.example', async () => {
    const config = loadConfig(join(examples, 'ci-guardrails.config.json'));
    const { violations } = checkWorkflows(join(examples, 'workflows'), config);
    for (const v of violations) log.warn('workflow.violation', `${v.rule}: ${v.message}`, { line: v.line, rule: v.rule });

    const ports = { workTracker: new MemoryWorkTracker(), notifier: new MemoryNotifier(), statusStore: new MemoryStatusStore(), config, log };
    const red = await runBranchWatch({ ...ports, getObservation: fileObservationSource(join(examples, 'observation-red.json')) });
    const replay = await runBranchWatch({ ...ports, getObservation: fileObservationSource(join(examples, 'observation-red.json')) });
    const green = await runBranchWatch({ ...ports, getObservation: fileObservationSource(join(examples, 'observation-green.json')) });

    const cancel = supersededRuns(readJson(join(examples, 'runs.json'), 'runs file'), config);
    log.info('plan-cancel.plan', `${cancel.length} superseded runs`, { ids: cancel });

    const monitorErrors = validateMonitors(readJson(join(examples, 'monitors.json'), 'monitors file'), config.monitors);
    if (monitorErrors.length) throw new Error(`example monitors invalid: ${monitorErrors.join('; ')}`);

    return {
      ok: true,
      violations: violations.length,
      alarm: red.actions.map((a) => a.type),
      replay: replay.actions.length,
      recovery: green.actions.map((a) => a.type),
      cancel,
    };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'ci-guardrails', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'ci-guardrails.jsonl') });
  await run({ log }).catch(() => { process.exitCode = 1; });
}
