// Entry point for `shipseat run db-safe-access example` and the package's public API.
// The example plays the whole hand-off in a temp folder with the in-memory engine:
// an agent writes a checks file, a human runs it, the agent reads the results.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { loadConfig } from './config.mjs';
import { runChecks } from './checks.mjs';
import { createEngine } from './engines/memory.mjs';

export { DEFAULTS, loadConfig, validateConfig, killSwitchReason } from './config.mjs';
export { checkSql, DEFAULT_DENY_KEYWORDS } from './guard.mjs';
export { runGuarded, GuardError } from './runner.mjs';
export { runChecks, readChecks, validateChecks, ChecksError } from './checks.mjs';
export { buildChains } from './blocking.mjs';
export { normalizeSnapshot, validateSnapshot, diffSchema, formatDiff } from './schema.mjs';
export { defineReadEngineConformance } from './conformance.mjs';
export { createEngine as createMemoryEngine } from './engines/memory.mjs';

const EXAMPLE_CHECKS = {
  name: 'shop-health',
  purpose: 'Count open orders and list the newest few, to see whether the order backlog is growing.',
  queries: [
    { id: 'open-orders', sql: "SELECT count(*) FROM orders WHERE status = 'open'" },
    { id: 'recent-orders', sql: 'SELECT id, status, qty FROM orders', maxRows: 3 },
  ],
};

/** Run the hand-off end to end. Returns the parsed results document. */
export async function run({ log }) {
  return log.action('db-safe-access.example', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-safe-access-'));
    try {
      const checksFile = join(dir, 'shop-health.json');
      writeFileSync(checksFile, JSON.stringify(EXAMPLE_CHECKS, null, 2));
      const config = loadConfig(undefined, dir);
      const { resultsFile, failed } = await runChecks(checksFile, { engine: createEngine(config), policy: config, log });
      const doc = JSON.parse(readFileSync(resultsFile, 'utf8'));
      log.info('db-safe-access.example.read', `agent reads ${doc.results.length} results, ${failed} failed`, { queries: doc.results.length, failed });
      return doc;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'db-safe-access', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'db-safe-access.jsonl') });
  await run({ log }).catch(() => { process.exitCode = 1; });
}
