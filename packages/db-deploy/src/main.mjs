// Public API, and the entry for `shipseat run db-deploy example`: check, plan, apply and re-apply
// the bundled shop example against the in-memory engine.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { checkFiles } from './check.mjs';
import { resolveConfig, loadConfig, validateConfig, DEFAULTS } from './config.mjs';
import { apply, plan, verify, inspect, DeployError, VERSION } from './deploy.mjs';
import { createEngine } from './engines/memory.mjs';
import { fingerprint, normalise, parseHeader, envAllows } from './files.mjs';

export { checkFiles, resolveConfig, loadConfig, validateConfig, DEFAULTS, apply, plan, verify, inspect, DeployError, VERSION, createEngine, fingerprint, normalise, parseHeader, envAllows };

const EXAMPLE_DIR = fileURLToPath(new URL('../examples/shop', import.meta.url));

/** Run the bundled example twice to show that the second run applies nothing. */
export async function run({ log }) {
  return log.action('db-deploy.example', async () => {
    const config = resolveConfig({ ...JSON.parse(readFileSync(join(EXAMPLE_DIR, 'db-deploy.config.json'), 'utf8')), engineOptions: {} }, { file: 'example config', baseDir: EXAMPLE_DIR });
    const violations = checkFiles(config);
    if (violations.length) throw new Error(`example files have ${violations.length} violation(s), first: ${violations[0].file}:${violations[0].line}: ${violations[0].message}`);
    const engine = createEngine(config);
    try {
      const opts = { env: 'dev' };
      await plan(config, engine, log, opts);
      const first = await apply(config, engine, log, opts);
      const second = await apply(config, engine, log, opts);
      await verify(config, engine, log, opts);
      return { ok: true, firstApplied: first.applied, secondApplied: second.applied };
    } finally {
      await engine.close();
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'db-deploy', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'db-deploy.jsonl') });
  await run({ log }).catch(() => { process.exitCode = 1; });
}
