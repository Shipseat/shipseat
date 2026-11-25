#!/usr/bin/env node
// Secret scan with gitleaks: every commit in history, then the working tree (catches uncommitted files).
// Run: npm run scan:secrets. Exit 0 = clean, 1 = findings or gitleaks missing/failed.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INSTALL = {
  win32: 'winget install gitleaks.gitleaks',
  darwin: 'brew install gitleaks',
  linux: 'brew install gitleaks, or a release binary from https://github.com/gitleaks/gitleaks/releases',
};

const gitleaks = (...args) => spawnSync('gitleaks', [...args, '--no-banner'], { cwd: root, stdio: 'inherit' });

if (gitleaks('version').error) {
  console.error(`secret-scan: gitleaks is not installed. Install it with: ${INSTALL[process.platform] ?? INSTALL.linux}`);
  process.exit(1);
}

let failed = false;
for (const mode of ['git', 'dir']) {
  const r = gitleaks(mode, '.', '--redact');
  if (r.status !== 0) { console.error(`secret-scan: gitleaks ${mode} exited ${r.status}`); failed = true; }
}
process.exit(failed ? 1 : 0);
