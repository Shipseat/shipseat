// Configuration: defaults for everything, unknown keys rejected, errors name the key.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const rule = (extra = {}) => ({ enabled: true, severity: 'error', ...extra });

/** Every setting and its default. */
export const DEFAULTS = Object.freeze({
  defaultBranch: 'main',
  protectedBranches: [],
  rules: {
    'timeout-required': rule({ maxMinutes: 60 }),
    'permissions-required': rule(),
    'pinned-actions': rule({ allowTagOwners: [] }),
    'concurrency-required': rule({ workflowPatterns: [] }),
    'no-secrets-in-run': rule(),
    'forbid-pull-request-target-checkout': rule({ checkoutActions: ['actions/checkout'] }),
    unparsed: rule(),
  },
  alert: {
    label: 'ci-red',
    titleTemplate: 'Default branch {branch} is failing at {shortSha}',
    channel: 'ci-alerts',
  },
  failuresToAlarm: 1,
  successesToRecover: 1,
  stateKey: 'ci-guardrails/branch-watch',
  neverCancel: [],
  monitors: {
    file: 'monitors.json',
    heartbeatFile: 'heartbeats.json',
    intervalMinSeconds: 10,
    intervalMaxSeconds: 86400,
    timeoutMinMs: 100,
    timeoutMaxMs: 120000,
    heartbeatGraceSeconds: 60,
    maxRedirects: 3,
  },
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function merge(defaults, user, path, errors) {
  const out = {};
  for (const key of Object.keys(user)) if (!(key in defaults)) errors.push(`unknown key ${path}${key}`);
  for (const [key, def] of Object.entries(defaults)) {
    const where = `${path}${key}`;
    out[key] = structuredClone(def); // stays in place when the user value is missing or invalid
    if (!(key in user)) continue;
    const v = user[key];
    if (isObj(def)) {
      if (!isObj(v)) { errors.push(`${where} must be an object`); continue; }
      out[key] = merge(def, v, `${where}.`, errors);
    } else if (Array.isArray(def)) {
      if (!Array.isArray(v)) errors.push(`${where} must be an array`);
      else out[key] = v;
    } else if (typeof v !== typeof def) errors.push(`${where} must be a ${typeof def}`);
    else out[key] = v;
  }
  return out;
}

const positiveInt = (v) => Number.isInteger(v) && v >= 1;

function neverCancelErrors(list) {
  const errors = [];
  list.forEach((e, i) => {
    if (typeof e === 'string' && e) return;
    const ok = isObj(e) && typeof e.workflow === 'string' && e.workflow && (e.branch === undefined || (typeof e.branch === 'string' && e.branch))
      && Object.keys(e).every((k) => k === 'workflow' || k === 'branch');
    if (!ok) errors.push(`neverCancel[${i}] must be a workflow name or {workflow, branch?}`);
  });
  return errors;
}

/**
 * Validate a user config object and fill in defaults.
 * @param {object} user
 * @returns {{config: object, errors: string[]}}
 */
export function validateConfig(user = {}) {
  if (!isObj(user)) return { config: structuredClone(DEFAULTS), errors: ['config must be an object'] };
  const errors = [];
  const config = merge(DEFAULTS, user, '', errors);
  for (const [id, r] of Object.entries(config.rules)) {
    if (!['error', 'warn'].includes(r.severity)) errors.push(`rules.${id}.severity must be error or warn`);
  }
  if (!positiveInt(config.rules['timeout-required'].maxMinutes)) errors.push('rules.timeout-required.maxMinutes must be a positive integer');
  if (!positiveInt(config.failuresToAlarm)) errors.push('failuresToAlarm must be a positive integer');
  if (!positiveInt(config.successesToRecover)) errors.push('successesToRecover must be a positive integer');
  for (const key of ['protectedBranches']) if (!config[key].every((s) => typeof s === 'string' && s)) errors.push(`${key} must be non-empty strings`);
  for (const [key, list] of [
    ['rules.pinned-actions.allowTagOwners', config.rules['pinned-actions'].allowTagOwners],
    ['rules.concurrency-required.workflowPatterns', config.rules['concurrency-required'].workflowPatterns],
    ['rules.forbid-pull-request-target-checkout.checkoutActions', config.rules['forbid-pull-request-target-checkout'].checkoutActions],
  ]) if (!list.every((s) => typeof s === 'string' && s)) errors.push(`${key} must be non-empty strings`);
  errors.push(...neverCancelErrors(config.neverCancel));
  for (const key of ['defaultBranch', 'stateKey']) if (!config[key]) errors.push(`${key} must not be empty`);
  for (const key of ['label', 'titleTemplate', 'channel']) if (!config.alert[key]) errors.push(`alert.${key} must not be empty`);
  const m = config.monitors;
  if (m.intervalMinSeconds > m.intervalMaxSeconds) errors.push('monitors.intervalMinSeconds must not exceed intervalMaxSeconds');
  if (m.timeoutMinMs > m.timeoutMaxMs) errors.push('monitors.timeoutMinMs must not exceed timeoutMaxMs');
  return { config, errors };
}

/**
 * Resolve a config object; throws one Error listing every problem.
 * @param {object} [user]
 * @returns {object} full config
 */
export function resolveConfig(user = {}) {
  const { config, errors } = validateConfig(user);
  if (errors.length) throw new Error(`ci-guardrails config: ${errors.join('; ')}`);
  return config;
}

/**
 * Load `ci-guardrails.config.json`. A missing default file means defaults; a missing explicit file is an error.
 * @param {string} [file] explicit path
 * @param {string} [cwd]
 */
export function loadConfig(file, cwd = process.cwd()) {
  const full = file ?? join(cwd, 'ci-guardrails.config.json');
  if (!existsSync(full)) {
    if (file) throw new Error(`config file not found: ${file}`);
    return resolveConfig({});
  }
  let user;
  try { user = JSON.parse(readFileSync(full, 'utf8')); } catch (err) { throw new Error(`cannot read config ${full}: ${err.message}`); }
  return resolveConfig(user);
}
