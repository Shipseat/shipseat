// Test helpers: a temp migration tree, a capturing logger, a ready config.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { resolveConfig } from '../src/config.mjs';

/** files: { 'shop/schema/001_a.sql': 'SQL' }. Returns { dir, config, write, cleanup }. */
export function makeTree(files = {}, configOverrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'db-deploy-'));
  const write = (rel, text) => {
    const p = join(dir, 'db', 'pg', rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
    return p;
  };
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  const config = resolveConfig({ root: 'db', engine: 'pg', catalogs: ['shop'], ...configOverrides }, { file: 'test config', baseDir: dir });
  return { dir, config, write, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A logger that keeps every line in `lines`. */
export function capture() {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'db-deploy', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  return { log, lines, events: () => lines.map((l) => l.event) };
}
