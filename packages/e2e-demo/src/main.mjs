// Public API, and the entry for `shipseat run e2e-demo example`: start the bundled shop on a random
// local port, run its scenes against it, print the coverage report, stop the shop.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { reportCoverage, runCommand } from './cli.mjs';
import { DEFAULTS, hostAllowed, loadConfig, resolveConfig, validateConfig } from './config.mjs';
import { computeCoverage, loadCoverage } from './coverage.mjs';
import { createHttpDriver } from './drivers/http.mjs';
import { initProject } from './init.mjs';
import { createDriver, runAll, runScene, runSuite, summarize } from './runner.mjs';
import { loadSceneFiles, validateScene, validateScenes } from './scene.mjs';
import { startShop } from '../examples/shop/server.mjs';

export { DEFAULTS, hostAllowed, loadConfig, resolveConfig, validateConfig, computeCoverage, loadCoverage, createHttpDriver, createDriver, initProject, runAll, runScene, runSuite, summarize, loadSceneFiles, validateScene, validateScenes, runCommand };

const EXAMPLE_DIR = fileURLToPath(new URL('../examples/shop', import.meta.url));

/** Run the bundled example. Fails when any scene fails; the deliberately uncovered feature is only reported. */
export async function run({ log }) {
  return log.action('e2e-demo.example', async () => {
    const token = randomUUID();
    const shop = await startShop({ token });
    const outDir = mkdtempSync(join(tmpdir(), 'e2e-demo-'));
    try {
      const raw = JSON.parse(readFileSync(join(EXAMPLE_DIR, 'e2e-demo.config.json'), 'utf8'));
      const config = resolveConfig({ ...raw, baseUrl: shop.url, resultsFile: join(outDir, 'e2e-results.json') }, { baseDir: EXAMPLE_DIR, file: 'example config' });
      const out = await runSuite(config, { log, env: { [config.tokenEnv]: token } });
      if (out.exitCode !== 0) throw new Error(`example scenes failed: ${out.summary.failed} of ${out.summary.total}`);
      const { report } = reportCoverage(config, loadSceneFiles(config.scenesDir).map((e) => e.scene), log);
      return { ok: true, summary: out.summary, coverage: { covered: report.covered, total: report.total } };
    } finally {
      await shop.close();
      rmSync(outDir, { recursive: true, force: true });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'e2e-demo', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'e2e-demo.jsonl') });
  await run({ log }).catch(() => { process.exitCode = 1; });
}
