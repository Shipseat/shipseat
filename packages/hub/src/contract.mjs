// Plugin manifest (shipseat-plugin.json) and org config contracts. Protocol 1.
// Hand-rolled validation: no dependencies, readable errors.

export const PROTOCOL = 1;
export const SUPPORTED_PROTOCOLS = [1];
export const ROLES = ['maintained', 'reference'];
export const PORTS = ['workTracker', 'sourceControl', 'changeReview', 'notifier', 'llm', 'statusStore', 'compute'];

const NAME = /^[a-z][a-z0-9-]{1,40}$/;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Returns a list of error strings; empty = valid. */
export function validatePluginManifest(m) {
  const e = [];
  if (!isObj(m)) return ['manifest must be an object'];
  if (!SUPPORTED_PROTOCOLS.includes(m.protocol)) e.push(`protocol must be one of ${SUPPORTED_PROTOCOLS.join(',')}`);
  if (!NAME.test(m.name ?? '')) e.push('name must match ' + NAME);
  if (!SEMVER.test(m.version ?? '')) e.push('version must be semver');
  if (!ROLES.includes(m.role)) e.push(`role must be one of ${ROLES.join(',')}`);
  if (typeof m.description !== 'string' || !m.description) e.push('description required');
  if (m.platforms !== undefined && !(Array.isArray(m.platforms) && m.platforms.every((p) => ['win32', 'darwin', 'linux'].includes(p)))) {
    e.push('platforms must list win32, darwin, linux');
  }
  if (!isObj(m.commands) || !Object.keys(m.commands).length) e.push('commands must be a non-empty object');
  else {
    for (const [k, c] of Object.entries(m.commands)) {
      if (!NAME.test(k)) e.push(`command name ${k} invalid`);
      if (typeof c?.entry !== 'string' || !c.entry.endsWith('.mjs')) e.push(`command ${k}: entry must be a .mjs path`);
      if (typeof c?.entry === 'string' && (c.entry.startsWith('/') || c.entry.includes('..') || /^[A-Za-z]:/.test(c.entry))) {
        e.push(`command ${k}: entry must be relative and inside the plugin`);
      }
    }
  }
  for (const key of ['provides', 'requires']) {
    if (m[key] === undefined) continue;
    if (!Array.isArray(m[key])) { e.push(`${key} must be an array`); continue; }
    m[key].forEach((p, i) => {
      if (!PORTS.includes(p?.port)) e.push(`${key}[${i}].port must be one of ${PORTS.join(',')}`);
      if (p?.capabilities !== undefined && !(Array.isArray(p.capabilities) && p.capabilities.every((c) => typeof c === 'string'))) {
        e.push(`${key}[${i}].capabilities must be strings`);
      }
      if (key === 'provides' && !NAME.test(p?.name ?? '')) e.push(`provides[${i}].name required`);
    });
  }
  return e;
}

/** Org config (shipseat.config.json). Every fixed value in the family lives here or in a plugin's own config. */
export function validateConfig(c) {
  const e = [];
  if (!isObj(c)) return ['config must be an object'];
  if (!SUPPORTED_PROTOCOLS.includes(c.protocol)) e.push(`protocol must be one of ${SUPPORTED_PROTOCOLS.join(',')}`);
  if (typeof c.org !== 'string' || !c.org) e.push('org required');
  if (typeof c.repo !== 'string' || !c.repo) e.push('repo required (used as the log "repo" field)');
  if (typeof c.logDir !== 'string' || !c.logDir) e.push('logDir required');
  if (!Array.isArray(c.plugins) || !c.plugins.every((p) => typeof p === 'string')) e.push('plugins must be an array of directory paths');
  if (c.providers !== undefined) {
    if (!isObj(c.providers)) e.push('providers must be an object');
    else for (const [port, sel] of Object.entries(c.providers)) {
      if (!PORTS.includes(port)) e.push(`providers.${port}: unknown port`);
      if (typeof sel?.plugin !== 'string' || typeof sel?.name !== 'string') e.push(`providers.${port}: needs plugin and name`);
    }
  }
  return e;
}
