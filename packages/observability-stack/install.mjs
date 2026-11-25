#!/usr/bin/env node
// Checks requirements and writes observability.config.json and .env.example into the current directory.
// Rerunnable: existing files are left alone. `--dry-run` lists every side effect and changes nothing.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { CONFIG_FILE, ENV_FILE_EXAMPLE } from './src/config.mjs';
import { init } from './src/init.mjs';
import { findExecutable } from './src/stack.mjs';

const dry = process.argv.includes('--dry-run');
const log = createLogger({ repo: 'shipseat', component: 'observability-stack-install' });

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { log.error('install.node', `node ${process.versions.node}, need >=22`); process.exit(1); }

if (findExecutable('docker')) log.info('install.docker', 'docker found');
else log.warn('install.docker', 'docker not found on PATH: init, render, ship and the tests work, but up and down need Docker');

if (dry) {
  for (const name of [CONFIG_FILE, ENV_FILE_EXAMPLE]) {
    log.info(existsSync(join(process.cwd(), name)) ? 'install.plan.keep' : 'install.plan.write', `${existsSync(join(process.cwd(), name)) ? 'would leave' : 'would write'} ${name}`, { file: name });
  }
} else await init({ dir: process.cwd(), log });
log.info('install.done', dry ? 'dry run complete, nothing changed' : 'installed; edit allowedEmails in the config, then run render and up');
