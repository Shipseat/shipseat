// Configuration: defaults for everything, unknown keys rejected, errors name the key.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const RULE_NAMES = ['unanimous', 'majority', 'any-block', 'quorum', 'weighted'];
export const UNAVAILABLE_MODES = ['block', 'ignore', 'retry-then-block'];
const REVIEWER_KEYS = ['id', 'provider', 'model', 'role', 'weight'];
const ID = /^[A-Za-z0-9._:@-]{1,64}$/;

/** Every setting and its default. */
export const DEFAULTS = Object.freeze({
  reviewers: [],
  rule: 'unanimous',
  quorum: 2,
  weights: {},
  threshold: 1,
  onUnavailable: 'block',
  repairAttempts: 1,
  maxDiffBytes: 200000,
  timeoutMs: 120000,
  concurrency: 4,
  blockerOverrides: true,
  promptFile: null,
  extraRedactPatterns: [],
  identity: 'review-panel',
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const posInt = (v) => Number.isInteger(v) && v >= 1;
const posNum = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

function reviewerErrors(list) {
  const errors = [];
  const seen = new Set();
  list.forEach((r, i) => {
    const where = `reviewers[${i}]`;
    if (!isObj(r)) { errors.push(`${where} must be an object`); return; }
    for (const k of Object.keys(r)) if (!REVIEWER_KEYS.includes(k)) errors.push(`unknown key ${where}.${k}`);
    if (!ID.test(r.id ?? '')) errors.push(`${where}.id must be 1-64 chars: letters, digits, . _ : @ -`);
    else if (seen.has(r.id)) errors.push(`${where}.id ${r.id} is used twice`);
    else seen.add(r.id);
    if (typeof r.provider !== 'string' || !r.provider) errors.push(`${where}.provider must be a non-empty string`);
    if (typeof r.model !== 'string' || !r.model) errors.push(`${where}.model must be a non-empty string`);
    if (r.role !== undefined && (typeof r.role !== 'string' || !r.role)) errors.push(`${where}.role must be a non-empty string`);
    if (r.weight !== undefined && !posNum(r.weight)) errors.push(`${where}.weight must be a positive number`);
  });
  return errors;
}

/**
 * Validate a user config object and fill in defaults.
 * @param {object} user
 * @returns {{config: object, errors: string[]}}
 */
export function validateConfig(user = {}) {
  const config = structuredClone(DEFAULTS);
  if (!isObj(user)) return { config, errors: ['config must be an object'] };
  const errors = [];
  for (const key of Object.keys(user)) {
    if (!(key in DEFAULTS)) errors.push(`unknown key ${key}`);
    else if (user[key] !== null || DEFAULTS[key] === null) config[key] = structuredClone(user[key]);
    else errors.push(`${key} must not be null`);
  }
  if (!Array.isArray(config.reviewers)) { errors.push('reviewers must be an array'); config.reviewers = []; } else errors.push(...reviewerErrors(config.reviewers));
  if (!RULE_NAMES.includes(config.rule)) errors.push(`rule must be one of ${RULE_NAMES.join(', ')}`);
  if (!posInt(config.quorum)) errors.push('quorum must be a positive integer');
  if (!isObj(config.weights) || !Object.values(config.weights).every(posNum)) errors.push('weights must be an object of positive numbers');
  else for (const id of Object.keys(config.weights)) if (!config.reviewers.some((r) => r?.id === id)) errors.push(`weights.${id} names no reviewer`);
  if (typeof config.threshold !== 'number' || !Number.isFinite(config.threshold) || config.threshold < 0) errors.push('threshold must be a number >= 0');
  if (!UNAVAILABLE_MODES.includes(config.onUnavailable)) errors.push(`onUnavailable must be one of ${UNAVAILABLE_MODES.join(', ')}`);
  if (!Number.isInteger(config.repairAttempts) || config.repairAttempts < 0) errors.push('repairAttempts must be an integer >= 0');
  for (const key of ['maxDiffBytes', 'timeoutMs', 'concurrency']) if (!posInt(config[key])) errors.push(`${key} must be a positive integer`);
  if (typeof config.blockerOverrides !== 'boolean') errors.push('blockerOverrides must be true or false');
  if (config.promptFile !== null && (typeof config.promptFile !== 'string' || !config.promptFile)) errors.push('promptFile must be a path or null');
  if (!Array.isArray(config.extraRedactPatterns)) errors.push('extraRedactPatterns must be an array of regular expression strings');
  else config.extraRedactPatterns.forEach((p, i) => {
    try { if (typeof p !== 'string' || !p) throw new Error('must be a non-empty string'); new RegExp(p, 'g'); } catch (err) { errors.push(`extraRedactPatterns[${i}]: ${err.message}`); }
  });
  if (typeof config.identity !== 'string' || !config.identity) errors.push('identity must be a non-empty string');
  if (config.rule === 'quorum' && config.reviewers.length && config.quorum > config.reviewers.length) {
    errors.push(`quorum ${config.quorum} exceeds the ${config.reviewers.length} reviewers`);
  }
  return { config, errors };
}

/**
 * Resolve a config object; throws one Error listing every problem.
 * @param {object} [user]
 * @returns {object} full config
 */
export function resolveConfig(user = {}) {
  const { config, errors } = validateConfig(user);
  if (errors.length) throw new Error(`review-panel config: ${errors.join('; ')}`);
  return config;
}

/**
 * Load `review-panel.config.json`. A missing default file means defaults; a missing explicit file is an error.
 * @param {string} [file] explicit path
 * @param {string} [cwd]
 */
export function loadConfig(file, cwd = process.cwd()) {
  const full = file ?? join(cwd, 'review-panel.config.json');
  if (!existsSync(full)) {
    if (file) throw new Error(`config file not found: ${file}`);
    return resolveConfig({});
  }
  let user;
  try { user = JSON.parse(readFileSync(full, 'utf8')); } catch (err) { throw new Error(`cannot read config ${full}: ${err.message}`); }
  return resolveConfig(user);
}
