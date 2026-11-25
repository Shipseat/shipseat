#!/usr/bin/env node
// Create packages/<name> from templates/package. Rerunnable: existing files are never overwritten.
// Usage: node scripts/new-package.mjs <name> "<description>"
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const log = createLogger({ repo: 'shipseat', component: 'new-package' });
const [name, description = 'TODO describe'] = process.argv.slice(2);

if (!/^[a-z][a-z0-9-]{1,40}$/.test(name ?? '')) { log.error('args.invalid', 'name must be lowercase letters, digits, dashes'); process.exit(1); }

const fill = (s) => s.replaceAll('{{name}}', name).replaceAll('{{description}}', description.replaceAll('"', '\\"'));
const created = [];
const skipped = [];

function copy(src, dst) {
  for (const entry of readdirSync(src)) {
    const from = join(src, entry);
    if (statSync(from).isDirectory()) { copy(from, join(dst, entry)); continue; }
    const to = join(dst, entry.replace(/\.tpl$/, ''));
    if (existsSync(to)) { skipped.push(to); continue; }
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, entry.endsWith('.tpl') ? fill(readFileSync(from, 'utf8')) : readFileSync(from));
    created.push(to);
  }
}

copy(join(root, 'templates', 'package'), join(root, 'packages', name));
mkdirSync(join(root, 'packages', name, 'examples'), { recursive: true });
log.info('new-package.ok', `${name}: ${created.length} created, ${skipped.length} kept`, { created: created.length, skipped: skipped.length });
