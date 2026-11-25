// Entry point for `shipseat run {{name}} example`. Replace the body; keep the logging shape.
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';

export async function run({ log }) {
  return log.action('{{name}}.example', async () => {
    log.info('{{name}}.hello', 'replace me');
    return { ok: true };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: '{{name}}', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, '{{name}}.jsonl') });
  await run({ log }).catch(() => { process.exitCode = 1; });
}
