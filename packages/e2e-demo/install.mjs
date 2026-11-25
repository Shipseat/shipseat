#!/usr/bin/env node
// Checks requirements, writes the starter config, sample scene and coverage map into the current
// directory if they are missing, then runs the bundled example.
// Rerunnable. `--dry-run` lists every side effect and changes nothing.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { initProject } from './src/init.mjs';

const dry = process.argv.includes('--dry-run');
const log = createLogger({ repo: 'shipseat', component: 'e2e-demo-install' });

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { log.error('install.node', `node ${process.versions.node}, need >=22`); process.exit(1); }

initProject({ dir: process.cwd(), dryRun: dry, log });

if (dry) log.info('install.example.plan', 'would run the bundled shop example (starts a local server on a random port, stops it afterwards)');
else {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./src/main.mjs', import.meta.url))], { stdio: 'inherit' });
  if (r.status !== 0) { log.error('install.example', `example failed, exit ${r.status}`); process.exit(1); }
}
log.info('install.done', dry ? 'dry run complete' : 'installed');
