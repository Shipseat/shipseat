#!/usr/bin/env node
// Checks requirements, writes a starter db-deploy.config.json if none exists, runs the example.
// Rerunnable. `--dry-run` lists every side effect and changes nothing.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';

const dry = process.argv.includes('--dry-run');
const log = createLogger({ repo: 'shipseat', component: 'db-deploy-install' });
const configPath = join(process.cwd(), 'db-deploy.config.json');

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { log.error('install.node', `node ${process.versions.node}, need >=22`); process.exit(1); }

if (existsSync(configPath)) log.info('install.config', `${configPath} exists, left unchanged`);
else if (dry) log.info('install.config.plan', `would write ${configPath}`);
else {
  writeFileSync(configPath, JSON.stringify({ root: 'db', engine: 'sql', catalogs: ['main'] }, null, 2) + '\n');
  log.info('install.config', `wrote ${configPath}`);
}

if (dry) log.info('install.example.plan', 'would run the bundled shop example against the in-memory engine');
else {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./src/main.mjs', import.meta.url))], { stdio: 'inherit' });
  if (r.status !== 0) { log.error('install.example', `example failed, exit ${r.status}`); process.exit(1); }
}
log.info('install.done', dry ? 'dry run complete' : 'installed');
