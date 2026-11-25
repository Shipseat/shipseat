// Configuration: documented defaults, strict validation (unknown keys rejected), path resolution.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const DEFAULT_CONFIG_FILE = 'e2e-demo.config.json';

/** Every setting with its default. Paths are relative to the config file. */
export const DEFAULTS = Object.freeze({
  driver: 'http',
  baseUrl: 'http://127.0.0.1:3000',
  allowedHosts: ['127.0.0.1', 'localhost'],
  tokenEnv: null,
  scenesDir: 'scenes',
  coverageFile: 'coverage.json',
  resultsFile: 'e2e-results.json',
  timeoutMs: 10000,
  retries: 0,
  parallel: 1,
  failOnFlaky: false,
  minCoveragePercent: 0,
});

export const DRIVERS = ['http'];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isStr = (v) => typeof v === 'string' && v.length > 0;

/** True when the URL's host (or host:port) is listed in allowedHosts. */
export function hostAllowed(url, allowedHosts) {
  const u = url instanceof URL ? url : new URL(url);
  return allowedHosts.includes(u.hostname) || allowedHosts.includes(u.host);
}

/** Returns error strings for a complete (defaults applied) config object. */
export function validateConfig(c) {
  const e = [];
  for (const k of Object.keys(c)) if (!(k in DEFAULTS)) e.push(`unknown key ${k}`);
  if (!DRIVERS.includes(c.driver)) e.push(`driver must be one of ${DRIVERS.join(', ')}`);
  if (!Array.isArray(c.allowedHosts) || !c.allowedHosts.length || !c.allowedHosts.every((h) => isStr(h) && !/[/\s]/.test(h))) {
    e.push('allowedHosts must be a non-empty list of host names (no scheme, no path)');
  }
  let base;
  try { base = new URL(c.baseUrl); } catch { e.push('baseUrl must be an absolute http or https URL'); }
  if (base && !['http:', 'https:'].includes(base.protocol)) e.push('baseUrl must use http or https');
  if (base && Array.isArray(c.allowedHosts) && !hostAllowed(base, c.allowedHosts)) e.push(`baseUrl host ${base.host} is not in allowedHosts`);
  if (c.tokenEnv !== null && !(typeof c.tokenEnv === 'string' && ENV_NAME.test(c.tokenEnv))) e.push('tokenEnv must be null or the NAME of an environment variable, never the token itself');
  for (const k of ['scenesDir', 'coverageFile', 'resultsFile']) if (!isStr(c[k])) e.push(`${k} must be a non-empty path`);
  if (!isInt(c.timeoutMs, 1, 600000)) e.push('timeoutMs must be an integer from 1 to 600000');
  if (!isInt(c.retries, 0, 10)) e.push('retries must be an integer from 0 to 10');
  if (!isInt(c.parallel, 1, 32)) e.push('parallel must be an integer from 1 to 32');
  if (typeof c.failOnFlaky !== 'boolean') e.push('failOnFlaky must be true or false');
  if (typeof c.minCoveragePercent !== 'number' || c.minCoveragePercent < 0 || c.minCoveragePercent > 100) e.push('minCoveragePercent must be a number from 0 to 100');
  return e;
}

/** Merge defaults, validate, resolve paths against baseDir. Throws one error naming every problem. */
export function resolveConfig(raw, { baseDir = process.cwd(), file = 'config' } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file}: must be a JSON object`);
  const c = { ...DEFAULTS, allowedHosts: [...DEFAULTS.allowedHosts], ...raw };
  const errors = validateConfig(c);
  if (errors.length) throw new Error(`${file}: ${errors.join('; ')}`);
  return { ...c, baseDir, scenesDir: resolve(baseDir, c.scenesDir), coverageFile: resolve(baseDir, c.coverageFile), resultsFile: resolve(baseDir, c.resultsFile) };
}

/** Read and resolve a config file. */
export function loadConfig(file = DEFAULT_CONFIG_FILE) {
  const path = resolve(file);
  let raw;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (err) { throw new Error(`cannot read config ${path}: ${err.message}`); }
  return resolveConfig(raw, { baseDir: dirname(path), file: path });
}
