// Configuration: defaults for everything, unknown keys rejected, errors name the key.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** Every setting and its default. Cost units are the operator's own. */
export const DEFAULTS = Object.freeze({
  minRunners: 0,
  maxRunners: 5,
  jobsPerRunner: 1,
  scaleUpQueueThreshold: 0,
  maxStepUp: 2,
  idleSeconds: 300,
  scaleUpCooldownSeconds: 60,
  scaleDownCooldownSeconds: 300,
  maxReplacementsPerHour: 3,
  costPerRunnerHour: 1,
  maxSpendPerDay: 120,
  stateKey: 'runner-pool/state',
  stopFile: 'runner-pool.stop',
  labels: [],
  machine: { size: 'small', image: 'runner-image' },
  namePrefix: 'runner',
  actionTimeoutSeconds: 120,
  registrationTimeoutSeconds: 600,
  notifyChannel: 'runner-pool',
});

// kind: int0 = integer >= 0, int1 = integer >= 1, pos = number > 0, nonneg = number >= 0
const KINDS = {
  minRunners: 'int0', maxRunners: 'int1', jobsPerRunner: 'int1', scaleUpQueueThreshold: 'int0', maxStepUp: 'int1',
  idleSeconds: 'nonneg', scaleUpCooldownSeconds: 'nonneg', scaleDownCooldownSeconds: 'nonneg', maxReplacementsPerHour: 'int0',
  costPerRunnerHour: 'pos', maxSpendPerDay: 'pos', actionTimeoutSeconds: 'pos', registrationTimeoutSeconds: 'pos',
};
const CHECKS = {
  int0: (v) => Number.isInteger(v) && v >= 0,
  int1: (v) => Number.isInteger(v) && v >= 1,
  pos: (v) => typeof v === 'number' && Number.isFinite(v) && v > 0,
  nonneg: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
};
const WORDS = { int0: 'an integer >= 0', int1: 'an integer >= 1', pos: 'a number > 0', nonneg: 'a number >= 0' };
const NAME_PREFIX = /^[a-z][a-z0-9-]{0,20}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.length > 0;

/**
 * Validate a user config object and fill in defaults.
 * @param {object} user
 * @returns {{config: object, errors: string[]}}
 */
export function validateConfig(user = {}) {
  if (!isObj(user)) return { config: structuredClone(DEFAULTS), errors: ['config must be an object'] };
  const errors = [];
  for (const k of Object.keys(user)) if (!(k in DEFAULTS)) errors.push(`unknown key ${k}`);
  const config = structuredClone(DEFAULTS);
  for (const [key, def] of Object.entries(DEFAULTS)) {
    if (!(key in user)) continue;
    const v = user[key];
    if (KINDS[key]) { if (CHECKS[KINDS[key]](v)) config[key] = v; else errors.push(`${key} must be ${WORDS[KINDS[key]]}`); }
    else if (key === 'labels') { if (Array.isArray(v) && v.every(nonEmpty)) config.labels = v; else errors.push('labels must be an array of non-empty strings'); }
    else if (key === 'machine') {
      if (!isObj(v)) { errors.push('machine must be an object'); continue; }
      for (const k of Object.keys(v)) if (!(k in def)) errors.push(`unknown key machine.${k}`);
      for (const k of Object.keys(def)) if (k in v) { if (nonEmpty(v[k])) config.machine[k] = v[k]; else errors.push(`machine.${k} must be a non-empty string`); }
    } else if (nonEmpty(v)) config[key] = v;
    else errors.push(`${key} must be a non-empty string`);
  }
  if (!NAME_PREFIX.test(config.namePrefix)) errors.push('namePrefix must be lowercase letters, digits and dashes, starting with a letter (max 21 chars)');
  if (config.minRunners > config.maxRunners) errors.push(`minRunners (${config.minRunners}) must not exceed maxRunners (${config.maxRunners})`);
  const floor = config.minRunners * 24 * config.costPerRunnerHour;
  if (floor > config.maxSpendPerDay) errors.push(`maxSpendPerDay (${config.maxSpendPerDay}) is below the cost of minRunners for a full day (${floor})`);
  return { config, errors };
}

/**
 * Resolve a config object; throws one Error listing every problem.
 * @param {object} [user]
 * @returns {object} full config
 */
export function resolveConfig(user = {}) {
  const { config, errors } = validateConfig(user);
  if (errors.length) throw new Error(`runner-pool config: ${errors.join('; ')}`);
  return config;
}

/**
 * Load `runner-pool.config.json`. A missing default file means defaults; a missing explicit file is an error.
 * @param {string} [file] explicit path
 * @param {string} [cwd]
 */
export function loadConfig(file, cwd = process.cwd()) {
  const full = file ?? join(cwd, 'runner-pool.config.json');
  if (!existsSync(full)) {
    if (file) throw new Error(`config file not found: ${file}`);
    return resolveConfig({});
  }
  let user;
  try { user = JSON.parse(readFileSync(full, 'utf8')); } catch (err) { throw new Error(`cannot read config ${full}: ${err.message}`); }
  return resolveConfig(user);
}
