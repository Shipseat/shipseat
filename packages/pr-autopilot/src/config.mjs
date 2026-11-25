// Configuration: defaults for everything, unknown keys rejected, every error names the key.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** Every setting and its default. Auto-merge is off unless the config says `true`. */
export const DEFAULTS = Object.freeze({
  autoMerge: false,
  maxFixAttempts: 3,
  requiredApprovals: 1,
  authorIdentity: 'author',
  reviewerIdentity: 'reviewer',
  mergerIdentity: 'merger',
  fixer: { command: null, args: [], timeoutMs: 600000, env: ['PATH', 'SystemRoot'] },
  mergeBranches: ['main'],
  denyPaths: ['.github/**'],
  holdLabel: 'hold',
  needsHumanLabel: 'needs-human',
  readyLabel: 'ready-to-merge',
  reviewLabel: 'needs-review',
  watchLabel: 'autopilot',
  stopFile: 'pr-autopilot.stop',
  stateKey: 'pr-autopilot',
  channel: 'pr-autopilot',
  intervalSeconds: 60,
});

const FIXER_KEYS = Object.keys(DEFAULTS.fixer);
const IDENT = /^[A-Za-z0-9._:@-]{1,64}$/;
const STATE_KEY = /^[A-Za-z0-9._/-]{1,100}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v, max = 200) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v);
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/**
 * Merge a user object over the defaults and validate it.
 * @param {object} [user]
 * @returns {{config: object, errors: string[]}} config is always complete; errors empty means usable.
 */
export function validateConfig(user = {}) {
  const errors = [];
  if (!isObj(user)) return { config: structuredClone(DEFAULTS), errors: ['config must be an object'] };
  for (const k of Object.keys(user)) if (!(k in DEFAULTS)) errors.push(`unknown key ${k}`);
  const c = { ...structuredClone(DEFAULTS), ...Object.fromEntries(Object.entries(user).filter(([k]) => k in DEFAULTS)) };

  if (user.fixer !== undefined) {
    if (!isObj(user.fixer)) { errors.push('fixer must be an object'); c.fixer = structuredClone(DEFAULTS.fixer); }
    else {
      for (const k of Object.keys(user.fixer)) if (!FIXER_KEYS.includes(k)) errors.push(`unknown key fixer.${k}`);
      c.fixer = { ...structuredClone(DEFAULTS.fixer), ...Object.fromEntries(Object.entries(user.fixer).filter(([k]) => FIXER_KEYS.includes(k))) };
    }
  }

  if (typeof c.autoMerge !== 'boolean') errors.push('autoMerge must be true or false');
  if (!isInt(c.maxFixAttempts, 0, 20)) errors.push('maxFixAttempts must be an integer from 0 to 20');
  if (!isInt(c.requiredApprovals, 1, 10)) errors.push('requiredApprovals must be an integer from 1 to 10');
  if (!isInt(c.intervalSeconds, 1, 86400)) errors.push('intervalSeconds must be an integer from 1 to 86400');
  for (const k of ['authorIdentity', 'reviewerIdentity', 'mergerIdentity']) if (!IDENT.test(c[k] ?? '')) errors.push(`${k} must be 1-64 chars: letters, digits, . _ : @ -`);
  for (const k of ['holdLabel', 'needsHumanLabel', 'readyLabel', 'reviewLabel', 'watchLabel', 'channel']) if (!nonEmpty(c[k], 80)) errors.push(`${k} must be a non-empty string`);
  if (!nonEmpty(c.stopFile, 500)) errors.push('stopFile must be a non-empty path');
  if (!STATE_KEY.test(c.stateKey ?? '')) errors.push('stateKey must be 1-100 chars: letters, digits, . _ / -');
  for (const k of ['mergeBranches', 'denyPaths']) if (!Array.isArray(c[k]) || !c[k].every((v) => nonEmpty(v, 300))) errors.push(`${k} must be a list of non-empty strings`);

  const labels = ['holdLabel', 'needsHumanLabel', 'readyLabel', 'reviewLabel'].map((k) => c[k]);
  if (new Set(labels).size !== labels.length) errors.push('holdLabel, needsHumanLabel, readyLabel and reviewLabel must all differ');

  const f = c.fixer;
  if (f.command !== null && !nonEmpty(f.command, 500)) errors.push('fixer.command must be null or a non-empty string');
  if (!Array.isArray(f.args) || !f.args.every((a) => typeof a === 'string')) errors.push('fixer.args must be a list of strings');
  if (!isInt(f.timeoutMs, 1000, 3600000)) errors.push('fixer.timeoutMs must be an integer from 1000 to 3600000');
  if (!Array.isArray(f.env) || !f.env.every((n) => typeof n === 'string' && ENV_NAME.test(n))) errors.push('fixer.env must be a list of environment variable names');

  if (c.autoMerge === true) {
    if (c.reviewerIdentity === c.authorIdentity) errors.push('autoMerge is true but reviewerIdentity equals authorIdentity: a change must never be approved by the account that wrote it');
    if (Array.isArray(c.mergeBranches) && c.mergeBranches.length === 0) errors.push('autoMerge is true but mergeBranches is empty, so nothing could ever merge');
  }
  return { config: c, errors };
}

/**
 * Read and validate a config file. Throws one error listing every problem.
 * @param {string} path
 * @returns {object} complete config
 */
export function loadConfig(path) {
  let raw;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (err) { throw new Error(`cannot read config ${path}: ${err.message}`); }
  const { config, errors } = validateConfig(raw);
  if (errors.length) throw new Error(`invalid config ${path}: ${errors.join('; ')}`);
  return config;
}

/** Directory that must exist for the kill switch file to be creatable. */
export const stopFileDir = (config) => dirname(resolve(config.stopFile));
