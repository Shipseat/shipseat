// Entry point for `shipseat run night-train example`: one full run with in-memory providers and a demo worker.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { resolveConfig } from './config.mjs';
import { run } from './train.mjs';
import { createProviders } from '../examples/providers.mjs';

export { run, plan } from './train.mjs';
export { resolveConfig, loadConfig, validateConfig, DEFAULTS } from './config.mjs';

/**
 * Run the example in a temporary directory. Returns the run result.
 * @param {{log: object}} ctx
 */
export async function example({ log }) {
  const dir = mkdtempSync(join(tmpdir(), 'night-train-example-'));
  try {
    const config = resolveConfig({
      windowStart: '', windowEnd: '',
      repoDir: join(dir, 'repo'), lockFile: join(dir, 'run.lock'), stopFile: join(dir, 'STOP'),
      worker: { command: process.execPath, args: [fileURLToPath(new URL('../examples/demo-worker.mjs', import.meta.url))], timeoutMs: 60000 },
      verifyCommands: [{ command: process.execPath, args: ['--version'] }],
    });
    const providers = await createProviders({ config });
    return await log.action('night-train.example', () => run({ config, providers, log, execute: true }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'night-train', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'night-train.jsonl') });
  const r = await example({ log }).catch(() => ({ code: 1 }));
  process.exitCode = r.code;
}
