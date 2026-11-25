// Configuration: defaults, loading, validation, kill switch.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** Every default, in one place. Config files override single keys. */
export const DEFAULTS = Object.freeze({
  maxRows: 1000,
  timeoutMs: 10_000,
  maxConcurrent: 1,
  queueTimeoutMs: 5000,
  denyKeywords: [],
  killSwitchFile: 'db-safe-access.kill',
  killSwitchEnv: 'DB_SAFE_ACCESS_KILL',
  logSql: false,
  checksDir: 'checks',
  resultsDir: 'results',
  engineOptions: {},
  blockingPolls: 3,
  blockingIntervalMs: 1000,
});

export const DEFAULT_CONFIG_FILE = 'db-safe-access.config.json';
const POSITIVE_INTS = ['maxRows', 'timeoutMs', 'maxConcurrent', 'queueTimeoutMs', 'blockingPolls'];
const PATHS = ['killSwitchFile', 'checksDir', 'resultsDir'];

/**
 * Returns error strings for a config object (the file contents, before defaults).
 * @param {unknown} c
 */
export function validateConfig(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['config must be an object'];
  const e = Object.keys(c).filter((k) => !(k in DEFAULTS)).map((k) => `unknown setting ${k}`);
  for (const k of [...POSITIVE_INTS, 'blockingIntervalMs']) {
    if (c[k] === undefined) continue;
    const min = k === 'blockingIntervalMs' ? 0 : 1;
    if (!Number.isInteger(c[k]) || c[k] < min) e.push(`${k} must be an integer >= ${min}`);
  }
  for (const k of [...PATHS, 'killSwitchEnv']) if (c[k] !== undefined && (typeof c[k] !== 'string' || !c[k])) e.push(`${k} must be a non-empty string`);
  if (c.logSql !== undefined && typeof c.logSql !== 'boolean') e.push('logSql must be true or false');
  if (c.denyKeywords !== undefined && !(Array.isArray(c.denyKeywords) && c.denyKeywords.every((k) => typeof k === 'string' && k.trim()))) e.push('denyKeywords must be an array of non-empty strings');
  if (c.engineOptions !== undefined && (!c.engineOptions || typeof c.engineOptions !== 'object' || Array.isArray(c.engineOptions))) e.push('engineOptions must be an object');
  return e;
}

/**
 * Load the config. `file` undefined: use db-safe-access.config.json in cwd if present, else defaults.
 * Relative paths in a config file resolve against that file's folder; with no file they resolve against cwd.
 * @param {string} [file]
 * @param {string} [cwd]
 */
export function loadConfig(file, cwd = process.cwd()) {
  const path = file ? resolve(cwd, file) : (existsSync(resolve(cwd, DEFAULT_CONFIG_FILE)) ? resolve(cwd, DEFAULT_CONFIG_FILE) : null);
  let raw = {};
  if (path) {
    try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (err) { throw new Error(`config ${path}: ${err.message}`); }
    const errors = validateConfig(raw);
    if (errors.length) throw new Error(`config ${path}: ${errors.join('; ')}`);
  }
  const baseDir = path ? dirname(path) : cwd;
  const config = { ...DEFAULTS, ...raw, baseDir, configFile: path };
  for (const k of PATHS) config[k] = resolve(baseDir, config[k]);
  return config;
}

/**
 * Returns a reason string when the kill switch is on (file exists or env var is "1"), else null.
 * @param {{killSwitchFile?: string, killSwitchEnv?: string}} policy
 */
export function killSwitchReason(policy, env = process.env) {
  if (policy.killSwitchFile && existsSync(policy.killSwitchFile)) return `kill switch file exists: ${policy.killSwitchFile}`;
  if (policy.killSwitchEnv && env[policy.killSwitchEnv] === '1') return `kill switch env ${policy.killSwitchEnv}=1`;
  // Under `shipseat run`, SHIPSEAT_ENV lists the variables the hub let through. If the kill switch
  // variable is not among them, the caller's setting could not reach us: refuse rather than fail open.
  if (policy.killSwitchEnv && env.SHIPSEAT_ENV !== undefined && !env.SHIPSEAT_ENV.split(',').includes(policy.killSwitchEnv)) {
    return `kill switch env ${policy.killSwitchEnv} is not passed by shipseat run; add it to "env" for db-safe-access in shipseat.config.json`;
  }
  return null;
}
