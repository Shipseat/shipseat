// Configuration for the observability stack: documented defaults, strict validation, loading.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const CONFIG_FILE = 'observability.config.json';
export const ENV_FILE_EXAMPLE = '.env.example';
/** Environment variable names the sign-in gateway needs. Values are never written by this package. */
export const REQUIRED_ENV = ['OAUTH2_PROXY_CLIENT_ID', 'OAUTH2_PROXY_CLIENT_SECRET', 'OAUTH2_PROXY_COOKIE_SECRET'];

export const DEFAULTS = Object.freeze({
  outDir: 'observability',
  images: { loki: 'grafana/loki:3.2.1', grafana: 'grafana/grafana:11.3.0', oauth2Proxy: 'quay.io/oauth2-proxy/oauth2-proxy:v7.7.1' },
  ports: { proxy: 4180, loki: 3100 },
  publicUrl: 'http://localhost:4180',
  allowedEmails: ['admin@example.com'],
  retentionDays: 30,
  logDir: 'logs',
  lokiUrl: 'http://127.0.0.1:3100',
  batchSize: 500,
  pollSeconds: 5,
  stateFile: 'observability/ship-state.json',
});

const KEYS = Object.keys(DEFAULTS);
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isPort = (v) => Number.isInteger(v) && v >= 1 && v <= 65535;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isUrl = (v, protocols) => { try { return protocols.includes(new URL(v).protocol); } catch { return false; } };

/** An image reference is pinned when it has an explicit tag (not "latest") or a sha256 digest. */
export function isPinnedImage(ref) {
  if (typeof ref !== 'string' || /\s/.test(ref) || !ref) return false;
  if (/@sha256:[0-9a-f]{64}$/.test(ref)) return true;
  const last = ref.split('/').pop();
  const colon = last.indexOf(':');
  return colon > 0 && last.slice(colon + 1) !== '' && last.slice(colon + 1) !== 'latest';
}

/** Merge a user config over the defaults (one level deep for images and ports). */
export function withDefaults(user) {
  const u = isObj(user) ? user : {};
  return { ...DEFAULTS, ...u, images: { ...DEFAULTS.images, ...(isObj(u.images) ? u.images : {}) }, ports: { ...DEFAULTS.ports, ...(isObj(u.ports) ? u.ports : {}) } };
}

/** Returns a list of error strings for a user config (before defaults); empty = valid. */
export function validateConfig(user) {
  if (!isObj(user)) return ['config must be an object'];
  const e = [];
  for (const k of Object.keys(user)) if (!KEYS.includes(k)) e.push(`unknown field ${k}`);
  if (!Array.isArray(user.allowedEmails) || !user.allowedEmails.length) e.push('allowedEmails is required and must be a non-empty list');
  const c = withDefaults(user);
  for (const [k, v] of Object.entries(c.images)) {
    if (!['loki', 'grafana', 'oauth2Proxy'].includes(k)) e.push(`unknown image ${k}`);
    else if (!isPinnedImage(v)) e.push(`images.${k} must be pinned to a version tag or digest, not "latest" or untagged (got ${JSON.stringify(v)})`);
  }
  for (const [k, v] of Object.entries(c.ports)) {
    if (!['proxy', 'loki'].includes(k)) e.push(`unknown port ${k}`);
    else if (!(k === 'loki' && v === null) && !isPort(v)) e.push(`ports.${k} must be 1-65535${k === 'loki' ? ' or null to not publish Loki' : ''}`);
  }
  if (Array.isArray(c.allowedEmails)) {
    for (const m of c.allowedEmails) if (typeof m !== 'string' || !EMAIL.test(m)) e.push(`allowedEmails: ${JSON.stringify(m)} is not a valid email address`);
    const lower = c.allowedEmails.filter((m) => typeof m === 'string').map((m) => m.toLowerCase());
    if (new Set(lower).size !== lower.length) e.push('allowedEmails has duplicates');
  }
  for (const k of ['outDir', 'logDir', 'stateFile']) if (typeof c[k] !== 'string' || !c[k]) e.push(`${k} must be a non-empty path`);
  if (!isInt(c.retentionDays, 1, 3650)) e.push('retentionDays must be an integer 1-3650');
  if (!isInt(c.batchSize, 1, 10000)) e.push('batchSize must be an integer 1-10000');
  if (typeof c.pollSeconds !== 'number' || !(c.pollSeconds > 0) || c.pollSeconds > 3600) e.push('pollSeconds must be a number greater than 0 and at most 3600');
  if (!isUrl(c.lokiUrl, ['http:', 'https:'])) e.push('lokiUrl must be an http(s) URL');
  if (!isUrl(c.publicUrl, ['http:', 'https:'])) e.push('publicUrl must be an http(s) URL');
  return e;
}

/**
 * Load and validate a config file. Relative paths (outDir, logDir, stateFile) resolve against the
 * config file's directory. Result also carries `file` and `dir`.
 */
export function loadConfig(path = CONFIG_FILE) {
  const file = resolve(path);
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`cannot read ${file}: ${err.message}`); }
  const errors = validateConfig(raw);
  if (errors.length) throw new Error(`${file}: ${errors.join('; ')}`);
  const dir = dirname(file);
  const c = withDefaults(raw);
  return { ...c, allowedEmails: c.allowedEmails.map((m) => m.toLowerCase()), file, dir, outDir: resolve(dir, c.outDir), logDir: resolve(dir, c.logDir), stateFile: resolve(dir, c.stateFile) };
}
