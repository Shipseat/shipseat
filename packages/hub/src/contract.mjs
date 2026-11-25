// Plugin manifest (shipseat-plugin.json) and org config contracts. Protocol 1.
// Hand-rolled validation: no dependencies, readable errors. Unknown fields are rejected so a
// field from a newer protocol is never silently ignored; use "extensions" for private data.
import { PORT_SPECS } from './ports.mjs';

export const PROTOCOL = 1;
export const SUPPORTED_PROTOCOLS = [1];
export const ROLES = ['maintained', 'reference'];
export const PORTS = Object.keys(PORT_SPECS);
export const MAX_JSON_BYTES = 1_000_000;

const NAME = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const IDENT = /^[A-Za-z0-9._:@-]{1,64}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const PLATFORMS = ['win32', 'darwin', 'linux'];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MANIFEST_KEYS = ['protocol', 'name', 'version', 'role', 'description', 'platforms', 'commands', 'provides', 'requires', 'env', 'extensions'];
const CONFIG_KEYS = ['protocol', 'org', 'repo', 'logDir', 'plugins', 'providers', 'env', 'extensions'];
const isEnvList = (v) => Array.isArray(v) && v.every((n) => typeof n === 'string' && ENV_NAME.test(n) && !n.startsWith('SHIPSEAT_'));

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const unknownKeys = (o, allowed) => Object.keys(o).filter((k) => !allowed.includes(k)).map((k) => `unknown field ${k} (put private data under "extensions")`);

/** True when a command entry is a safe relative path to a .mjs file inside the plugin. */
export function isSafeEntry(entry) {
  if (typeof entry !== 'string' || !entry.endsWith('.mjs') || entry.includes('\0') || entry.includes('\\')) return false;
  if (entry.startsWith('/') || /^[A-Za-z]:/.test(entry) || entry.startsWith('//')) return false;
  return !entry.split('/').some((seg) => seg === '..' || seg === '');
}

function validateCapabilities(list, port, where, e) {
  if (list === undefined) return;
  if (!Array.isArray(list) || !list.every((c) => typeof c === 'string')) { e.push(`${where}.capabilities must be strings`); return; }
  if (new Set(list).size !== list.length) e.push(`${where}.capabilities has duplicates`);
  const known = Object.keys(PORT_SPECS[port]?.capabilities ?? {});
  for (const c of list) if (PORT_SPECS[port] && !known.includes(c)) e.push(`${where}: port ${port} has no capability ${c}`);
}

/** Returns a list of error strings; empty = valid. */
export function validatePluginManifest(m) {
  const e = [];
  if (!isObj(m)) return ['manifest must be an object'];
  e.push(...unknownKeys(m, MANIFEST_KEYS));
  if (!SUPPORTED_PROTOCOLS.includes(m.protocol)) e.push(`protocol must be one of ${SUPPORTED_PROTOCOLS.join(',')}`);
  if (!NAME.test(m.name ?? '')) e.push('name must match ' + NAME);
  if (!SEMVER.test(m.version ?? '')) e.push('version must be semver');
  if (!ROLES.includes(m.role)) e.push(`role must be one of ${ROLES.join(',')}`);
  if (typeof m.description !== 'string' || !m.description) e.push('description required');
  if (m.platforms !== undefined) {
    const ok = Array.isArray(m.platforms) && m.platforms.length > 0 && m.platforms.every((p) => PLATFORMS.includes(p)) && new Set(m.platforms).size === m.platforms.length;
    if (!ok) e.push('platforms must be a non-empty unique list of win32, darwin, linux');
  }
  if (m.env !== undefined && !isEnvList(m.env)) e.push('env must be a list of environment variable names (not SHIPSEAT_*)');
  if (!isObj(m.commands) || !Object.keys(m.commands).length) e.push('commands must be a non-empty object');
  else {
    for (const [k, c] of Object.entries(m.commands)) {
      if (!NAME.test(k)) e.push(`command name ${k} invalid`);
      if (!isSafeEntry(c?.entry)) e.push(`command ${k}: entry must be a relative .mjs path inside the plugin (no .., no absolute, no backslash)`);
    }
  }
  for (const key of ['provides', 'requires']) {
    if (m[key] === undefined) continue;
    if (!Array.isArray(m[key])) { e.push(`${key} must be an array`); continue; }
    const seen = new Set();
    m[key].forEach((p, i) => {
      if (!PORTS.includes(p?.port)) { e.push(`${key}[${i}].port must be one of ${PORTS.join(',')}`); return; }
      validateCapabilities(p.capabilities, p.port, `${key}[${i}]`, e);
      if (key === 'provides') {
        if (!NAME.test(p?.name ?? '')) e.push(`provides[${i}].name required`);
        const id = `${p.port}:${p.name}`;
        if (seen.has(id)) e.push(`provides[${i}] duplicates ${id}`);
        seen.add(id);
      }
    });
  }
  return e;
}

/** Org config (shipseat.config.json). Every fixed value in the family lives here or in a plugin's own config. */
export function validateConfig(c) {
  const e = [];
  if (!isObj(c)) return ['config must be an object'];
  e.push(...unknownKeys(c, CONFIG_KEYS));
  if (!SUPPORTED_PROTOCOLS.includes(c.protocol)) e.push(`protocol must be one of ${SUPPORTED_PROTOCOLS.join(',')}`);
  if (typeof c.org !== 'string' || !c.org) e.push('org required');
  if (!IDENT.test(c.repo ?? '')) e.push('repo must be 1-64 chars: letters, digits, . _ : @ - (it is the log "repo" field, never a path)');
  if (typeof c.logDir !== 'string' || !c.logDir) e.push('logDir required');
  if (!Array.isArray(c.plugins) || !c.plugins.length || !c.plugins.every((p) => typeof p === 'string' && p)) e.push('plugins must be a non-empty array of directory paths');
  if (c.env !== undefined) {
    if (!isObj(c.env)) e.push('env must be an object: plugin name to a list of environment variable names');
    else for (const [plugin, names] of Object.entries(c.env)) {
      if (!NAME.test(plugin)) e.push(`env.${plugin}: not a plugin name`);
      if (!isEnvList(names)) e.push(`env.${plugin} must be a list of environment variable names (not SHIPSEAT_*)`);
    }
  }
  if (c.providers !== undefined) {
    if (!isObj(c.providers)) e.push('providers must be an object');
    else for (const [port, sel] of Object.entries(c.providers)) {
      if (!PORTS.includes(port)) e.push(`providers.${port}: unknown port`);
      if (!NAME.test(sel?.plugin ?? '') || !NAME.test(sel?.name ?? '')) e.push(`providers.${port}: needs plugin and name (valid identifiers)`);
    }
  }
  return e;
}

/**
 * For each config.providers selection, find the providing plugin and check that every
 * `requires` capability of every plugin for that port is offered. Returns error strings.
 */
export function resolveProviders(config, plugins) {
  const e = [];
  for (const [port, sel] of Object.entries(config.providers ?? {})) {
    const owner = plugins.find((p) => p.manifest?.name === sel.plugin);
    const prov = owner?.manifest.provides?.find((x) => x.port === port && x.name === sel.name);
    if (!prov) { e.push(`${port}: no plugin ${sel.plugin} provides ${sel.name}`); continue; }
    for (const p of plugins) for (const r of p.manifest?.requires ?? []) {
      if (r.port !== port) continue;
      const missing = (r.capabilities ?? []).filter((c) => !(prov.capabilities ?? []).includes(c));
      if (missing.length) e.push(`${port}: ${p.manifest.name} requires ${missing.join(',')} but ${sel.plugin}/${sel.name} does not provide it`);
    }
  }
  return e;
}
