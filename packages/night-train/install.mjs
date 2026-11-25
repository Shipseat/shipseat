#!/usr/bin/env node
// Checks requirements, writes a starter config if none exists, runs the example.
// Rerunnable. `--dry-run` lists every side effect and changes nothing.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';

const dry = process.argv.includes('--dry-run');
const log = createLogger({ repo: 'shipseat', component: 'night-train-install' });
const configPath = join(process.cwd(), 'night-train.config.json');

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { log.error('install.node', `node ${process.versions.node}, need >=22`); process.exit(1); }

if (existsSync(configPath)) log.info('install.config', 'config exists, left unchanged');
else if (dry) log.info('install.config.plan', `would write ${configPath}`);
else {
  writeFileSync(configPath, JSON.stringify({ windowStart: '22:00', windowEnd: '06:00', maxItemsPerRun: 1, maxAttempts: 3, worker: { command: '', args: [], timeoutMs: 1800000, env: [] } }, null, 2) + '\n');
  log.info('install.config', `wrote ${configPath}; set worker.command before the first run`);
}

if (dry) log.info('install.example.plan', 'would run the example (in-memory providers, temp directory, nothing else touched)');
else {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./src/main.mjs', import.meta.url))], { stdio: 'inherit' });
  if (r.status !== 0) { log.error('install.example', `example failed, exit ${r.status}`); process.exit(1); }
}
log.info('install.done', dry ? 'dry run complete' : 'installed');
