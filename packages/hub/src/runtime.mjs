// Config loading, plugin discovery, and log-based status. No output here: callers log.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { validateConfig, validatePluginManifest } from './contract.mjs';
import { validateLine } from '@shipseat/log';

export const CONFIG_FILE = 'shipseat.config.json';
export const MANIFEST_FILE = 'shipseat-plugin.json';

/** Nearest shipseat.config.json in cwd or a parent folder; cwd/shipseat.config.json when none exists (so the error names it). */
export function findConfig(cwd = process.cwd()) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, CONFIG_FILE))) return join(dir, CONFIG_FILE);
    if (dirname(dir) === dir) return resolve(cwd, CONFIG_FILE);
  }
}

/** `path` given: that file, relative to cwd. Not given: the nearest shipseat.config.json at or above cwd. */
export function loadConfig(path, cwd = process.cwd()) {
  const file = path ? resolve(cwd, path) : findConfig(cwd);
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`cannot read ${file}: ${err.message}`); }
  const errors = validateConfig(raw);
  if (errors.length) throw new Error(`${file}: ${errors.join('; ')}`);
  const base = dirname(file);
  return { ...raw, file, logDir: resolve(base, raw.logDir), plugins: raw.plugins.map((p) => resolve(base, p)) };
}

/** Each entry in config.plugins is a plugin directory, or a directory whose children are plugin directories. */
export function discoverPlugins(config) {
  const dirs = [];
  for (const p of config.plugins) {
    if (existsSync(join(p, MANIFEST_FILE))) dirs.push(p);
    else if (existsSync(p) && statSync(p).isDirectory()) {
      for (const n of readdirSync(p)) if (existsSync(join(p, n, MANIFEST_FILE))) dirs.push(join(p, n));
    }
  }
  return dirs.map((dir) => {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), 'utf8'));
      return { dir, manifest, errors: validatePluginManifest(manifest) };
    } catch (err) {
      return { dir, manifest: null, errors: [`unreadable manifest: ${err.message}`] };
    }
  });
}

/** Reads *.jsonl logs; returns per repo/component the last event and the last failure. */
export function readStatus(logDir) {
  const rows = new Map();
  if (!existsSync(logDir)) return [];
  for (const f of readdirSync(logDir).filter((n) => n.endsWith('.jsonl')).sort()) {
    for (const text of readFileSync(join(logDir, f), 'utf8').split('\n')) {
      if (!text.trim()) continue;
      let l;
      try { l = JSON.parse(text); } catch { continue; }
      if (validateLine(l).length) continue;
      const key = `${l.repo}/${l.component}`;
      const row = rows.get(key) ?? { key, lastTs: '', lastEvent: '', lastFail: null, runs: new Set() };
      if (l.ts >= row.lastTs) { row.lastTs = l.ts; row.lastEvent = l.event; }
      if (l.event.endsWith('.fail') && (!row.lastFail || l.ts >= row.lastFail.ts)) row.lastFail = { ts: l.ts, event: l.event, message: l.message };
      row.runs.add(l.runId);
      rows.set(key, row);
    }
  }
  return [...rows.values()].map((r) => ({ ...r, runs: r.runs.size })).sort((a, b) => a.key.localeCompare(b.key));
}
