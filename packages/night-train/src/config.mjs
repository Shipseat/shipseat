// Configuration: defaults for everything, unknown keys rejected, errors name the key.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { WORK_STATES } from '@shipseat/hub';

/** Every setting and its default. Relative paths resolve against the current directory. */
export const DEFAULTS = Object.freeze({
  windowStart: '22:00', // UTC HH:MM; may wrap midnight. Empty windowStart and windowEnd = no window.
  windowEnd: '06:00',
  maxItemsPerRun: 1,
  maxAttempts: 3,
  maxQuotaPercent: 80,
  claimLabel: 'night-train',
  owner: 'night-train',
  baseBranch: 'main',
  protectedBranches: ['main'],
  branchTemplate: 'night-train/{id}-{attempt}',
  repoDir: '.',
  worker: { command: '', args: [], timeoutMs: 1800000, env: [] },
  verifyCommands: [],
  verifyTimeoutMs: 600000,
  lockFile: '.night-train/run.lock',
  lockStaleSeconds: 14400,
  stopFile: '.night-train/STOP',
  labels: { change: ['night-train'] },
  states: { delivered: 'delivered', needsHuman: 'needs-human' },
  changeLinkTemplate: 'change {changeId} on branch {branch}',
  statusKey: 'night-train',
  notifyChannel: 'night-train',
  allowUnsafeClaim: false,
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const positiveInt = (v) => Number.isInteger(v) && v >= 1;
const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function merge(defaults, user, path, errors) {
  const out = {};
  for (const key of Object.keys(user)) if (!(key in defaults)) errors.push(`unknown key ${path}${key}`);
  for (const [key, def] of Object.entries(defaults)) {
    const where = `${path}${key}`;
    out[key] = structuredClone(def);
    if (!(key in user)) continue;
    const v = user[key];
    if (isObj(def)) {
      if (!isObj(v)) { errors.push(`${where} must be an object`); continue; }
      out[key] = merge(def, v, `${where}.`, errors);
    } else if (Array.isArray(def)) {
      if (!Array.isArray(v)) errors.push(`${where} must be an array`); else out[key] = v;
    } else if (typeof v !== typeof def) errors.push(`${where} must be a ${typeof def}`);
    else out[key] = v;
  }
  return out;
}

const strings = (list) => list.every((s) => typeof s === 'string' && s);

/** Fill the branch template. The item id is reduced to branch-safe characters. */
export function renderBranch(template, id, attempt) {
  return template.replaceAll('{id}', String(id).replace(/[^A-Za-z0-9._-]/g, '-')).replaceAll('{attempt}', String(attempt));
}

/**
 * Validate a user config object and fill in defaults.
 * @param {object} user
 * @returns {{config: object, errors: string[]}}
 */
export function validateConfig(user = {}) {
  if (!isObj(user)) return { config: structuredClone(DEFAULTS), errors: ['config must be an object'] };
  const errors = [];
  const c = merge(DEFAULTS, user, '', errors);
  for (const k of ['maxItemsPerRun', 'maxAttempts', 'lockStaleSeconds', 'verifyTimeoutMs']) if (!positiveInt(c[k])) errors.push(`${k} must be a positive integer`);
  if (!positiveInt(c.worker.timeoutMs)) errors.push('worker.timeoutMs must be a positive integer');
  if (!(c.maxQuotaPercent >= 0 && c.maxQuotaPercent <= 100)) errors.push('maxQuotaPercent must be between 0 and 100');
  if (c.windowStart !== '' || c.windowEnd !== '') {
    if (!HM.test(c.windowStart) || !HM.test(c.windowEnd)) errors.push('windowStart and windowEnd must both be HH:MM (UTC), or both empty for no window');
    else if (c.windowStart === c.windowEnd) errors.push('windowStart and windowEnd must differ (use empty strings for no window)');
  }
  for (const k of ['claimLabel', 'owner', 'baseBranch', 'repoDir', 'lockFile', 'stopFile', 'statusKey', 'notifyChannel', 'branchTemplate', 'changeLinkTemplate']) if (!c[k]) errors.push(`${k} must not be empty`);
  if (!c.branchTemplate.includes('{id}')) errors.push('branchTemplate must contain {id}');
  const sample = renderBranch(c.branchTemplate, 'x', 1);
  if (sample.startsWith('/') || sample.includes('..') || /\s/.test(sample)) errors.push(`branchTemplate renders an unsafe branch name: ${sample}`);
  if (!strings(c.protectedBranches)) errors.push('protectedBranches must be non-empty strings');
  if (c.protectedBranches.includes(sample)) errors.push(`branchTemplate renders a protected branch: ${sample}`);
  if (typeof c.worker.command !== 'string') errors.push('worker.command must be a string');
  if (!c.worker.args.every((a) => typeof a === 'string')) errors.push('worker.args must be strings');
  if (!c.worker.env.every((n) => typeof n === 'string' && ENV_NAME.test(n))) errors.push('worker.env must be environment variable names');
  c.verifyCommands.forEach((v, i) => {
    const ok = isObj(v) && typeof v.command === 'string' && v.command && Array.isArray(v.args) && v.args.every((a) => typeof a === 'string')
      && Object.keys(v).every((k) => ['command', 'args', 'timeoutMs'].includes(k)) && (v.timeoutMs === undefined || positiveInt(v.timeoutMs));
    if (!ok) errors.push(`verifyCommands[${i}] must be {command, args[], timeoutMs?}`);
  });
  if (!strings(c.labels.change)) errors.push('labels.change must be non-empty strings');
  for (const [k, v] of Object.entries(c.states)) if (!WORK_STATES.includes(v)) errors.push(`states.${k} must be one of ${WORK_STATES.join(',')}`);
  return { config: c, errors };
}

/**
 * Resolve a config object; throws one Error listing every problem.
 * @param {object} [user]
 */
export function resolveConfig(user = {}) {
  const { config, errors } = validateConfig(user);
  if (errors.length) throw new Error(`night-train config: ${errors.join('; ')}`);
  return config;
}

/**
 * Load `night-train.config.json`. A missing default file means defaults; a missing explicit file is an error.
 * @param {string} [file] explicit path
 * @param {string} [cwd]
 */
export function loadConfig(file, cwd = process.cwd()) {
  const full = file ?? join(cwd, 'night-train.config.json');
  if (!existsSync(full)) {
    if (file) throw new Error(`config file not found: ${file}`);
    return resolveConfig({});
  }
  let user;
  try { user = JSON.parse(readFileSync(full, 'utf8')); } catch (err) { throw new Error(`cannot read config ${full}: ${err.message}`); }
  return resolveConfig(user);
}
