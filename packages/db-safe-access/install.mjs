#!/usr/bin/env node
// Checks requirements, writes a starter config and the checks/results folders if missing, runs the example.
// Rerunnable. `--dry-run` lists every side effect and changes nothing.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { DEFAULTS, DEFAULT_CONFIG_FILE } from './src/config.mjs';

const dry = process.argv.includes('--dry-run');
const log = createLogger({ repo: 'shipseat', component: 'db-safe-access-install' });
const configPath = join(process.cwd(), DEFAULT_CONFIG_FILE);

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { log.error('install.node', `node ${process.versions.node}, need >=22`); process.exit(1); }

if (existsSync(configPath)) log.info('install.config', `${configPath} exists, left unchanged`);
else if (dry) log.info('install.config.plan', `would write ${configPath}`);
else {
  const starter = { maxRows: DEFAULTS.maxRows, timeoutMs: DEFAULTS.timeoutMs, checksDir: DEFAULTS.checksDir, resultsDir: DEFAULTS.resultsDir };
  writeFileSync(configPath, `${JSON.stringify(starter, null, 2)}\n`);
  log.info('install.config', `wrote ${configPath}`);
}

for (const dir of [DEFAULTS.checksDir, DEFAULTS.resultsDir]) {
  const path = join(process.cwd(), dir);
  if (existsSync(path)) log.info('install.dir', `${path} exists, left unchanged`);
  else if (dry) log.info('install.dir.plan', `would create ${path}`);
  else { mkdirSync(path, { recursive: true }); log.info('install.dir', `created ${path}`); }
}

if (dry) log.info('install.example.plan', 'would run the example (in-memory engine, temp folder)');
else {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./src/main.mjs', import.meta.url))], { stdio: 'inherit' });
  if (r.status !== 0) { log.error('install.example', `example failed, exit ${r.status}`); process.exit(1); }
}
log.info('install.done', dry ? 'dry run complete' : 'installed');
