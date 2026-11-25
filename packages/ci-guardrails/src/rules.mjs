// Workflow-file rules. Each rule reads the parsed tree and reports {line, message}.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseYaml, UnsupportedYaml, entry, get, items, str } from './yaml.mjs';

const SHA = /^[0-9a-f]{40}$/;
const DOCKER_DIGEST = /@sha256:[0-9a-f]{64}$/;

function jobs(doc) {
  const node = get(doc, 'jobs');
  return node?.type === 'map' ? node.entries.filter((e) => e.value.type === 'map') : [];
}

function steps(job) {
  return items(get(job.value, 'steps')).filter((s) => s.type === 'map');
}

const wildcard = (pattern) => new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

function timeoutRequired(doc, opts, add) {
  for (const job of jobs(doc)) {
    if (get(job.value, 'uses')) continue; // a reusable-workflow call cannot set timeout-minutes
    const t = entry(job.value, 'timeout-minutes');
    if (!t) { add(job.line, `job ${job.key}: timeout-minutes is missing`); continue; }
    const v = str(t.value) ?? '';
    if (v.includes('${{')) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) add(t.line, `job ${job.key}: timeout-minutes must be a positive number, got "${v}"`);
    else if (n > opts.maxMinutes) add(t.line, `job ${job.key}: timeout-minutes ${n} exceeds the maximum ${opts.maxMinutes}`);
  }
}

function permissionsRequired(doc, opts, add) {
  const check = (e, where) => {
    if (str(e.value) === 'write-all') add(e.line, `${where}: permissions must not be write-all`);
  };
  const top = entry(doc, 'permissions');
  if (top) check(top, 'workflow');
  const list = jobs(doc);
  for (const job of list) {
    const p = entry(job.value, 'permissions');
    if (p) check(p, `job ${job.key}`);
    else if (!top) add(job.line, `job ${job.key}: no permissions block (set it on the job or at the top level)`);
  }
  if (!top && !list.length) add(1, 'no permissions block at the top level');
}

function usesRefs(doc) {
  const refs = [];
  for (const job of jobs(doc)) {
    const own = entry(job.value, 'uses');
    if (own) refs.push({ line: own.line, ref: str(own.value) ?? '', job: job.key });
    for (const step of steps(job)) {
      const u = entry(step, 'uses');
      if (u) refs.push({ line: u.line, ref: str(u.value) ?? '', job: job.key });
    }
  }
  return refs;
}

function pinnedActions(doc, opts, add) {
  const owners = opts.allowTagOwners.map((o) => o.toLowerCase());
  for (const { line, ref } of usesRefs(doc)) {
    if (ref.startsWith('./')) continue;
    if (ref.startsWith('docker://')) {
      if (!DOCKER_DIGEST.test(ref)) add(line, `${ref} must be pinned by sha256 digest`);
      continue;
    }
    const at = ref.lastIndexOf('@');
    const owner = ref.split('/')[0].toLowerCase();
    if (owners.includes(owner)) continue;
    if (at < 0) add(line, `${ref} has no ref; pin it to a full commit SHA`);
    else if (!SHA.test(ref.slice(at + 1))) add(line, `${ref} is not pinned to a full 40-character commit SHA`);
  }
}

function concurrencyRequired(doc, opts, add) {
  if (!opts.workflowPatterns.length) return;
  const name = str(get(doc, 'name')) ?? '';
  const matcher = opts.workflowPatterns.map(wildcard);
  if (!matcher.some((re) => re.test(name))) return;
  if (get(doc, 'concurrency')) return;
  const list = jobs(doc);
  const missing = list.filter((j) => !get(j.value, 'concurrency'));
  if (!list.length) add(1, `workflow "${name}": concurrency is missing`);
  for (const job of missing) add(job.line, `workflow "${name}", job ${job.key}: concurrency is missing (set it on the workflow or on every job)`);
}

function noSecretsInRun(doc, opts, add) {
  const expr = /\$\{\{[^}]*\bsecrets\b[^}]*\}\}/;
  for (const job of jobs(doc)) {
    for (const step of steps(job)) {
      const run = get(step, 'run');
      if (run?.type !== 'scalar') continue;
      const lines = run.body ?? [{ text: str(run) ?? '', line: run.line }];
      for (const l of lines) {
        if (expr.test(l.text)) add(l.line, `job ${job.key}: a secret is interpolated into run; pass it through env: instead`);
      }
    }
  }
}

function hasTrigger(doc, name) {
  const on = get(doc, 'on');
  if (!on) return false;
  if (on.type === 'scalar') return str(on) === name;
  if (on.type === 'seq') return on.items.some((i) => str(i) === name);
  return Boolean(entry(on, name));
}

function pullRequestTargetCheckout(doc, opts, add) {
  if (!hasTrigger(doc, 'pull_request_target')) return;
  const headRef = /pull_request\.head|head_ref|workflow_run\.head/;
  const actions = opts.checkoutActions.map((a) => a.toLowerCase());
  for (const job of jobs(doc)) {
    for (const step of steps(job)) {
      const uses = (str(get(step, 'uses')) ?? '').toLowerCase();
      if (actions.includes(uses.split('@')[0])) {
        const w = get(step, 'with');
        for (const key of ['ref', 'repository']) {
          const e = entry(w, key);
          if (e && headRef.test(str(e.value) ?? '')) add(e.line, `job ${job.key}: pull_request_target checks out the pull request head (${key})`);
        }
      }
      const run = get(step, 'run');
      if (run?.type === 'scalar') {
        for (const l of run.body ?? [{ text: str(run) ?? '', line: run.line }]) {
          if (/\bgh\s+pr\s+checkout\b/.test(l.text)) add(l.line, `job ${job.key}: pull_request_target runs "gh pr checkout"`);
        }
      }
    }
  }
}

/** Rule id -> check function. */
export const RULES = {
  'timeout-required': timeoutRequired,
  'permissions-required': permissionsRequired,
  'pinned-actions': pinnedActions,
  'concurrency-required': concurrencyRequired,
  'no-secrets-in-run': noSecretsInRun,
  'forbid-pull-request-target-checkout': pullRequestTargetCheckout,
};

/**
 * Check one workflow file's text.
 * @param {string} text
 * @param {string} file name used in reports
 * @param {object} config resolved config
 * @returns {{file:string, line:number, rule:string, severity:string, message:string}[]}
 */
export function checkWorkflowText(text, file, config) {
  const out = [];
  const unparsed = config.rules.unparsed;
  const fail = (line, message) => {
    if (unparsed.enabled) out.push({ file, line, rule: 'unparsed', severity: unparsed.severity, message: `${message}; the file was not checked` });
    return out;
  };
  let doc;
  try { doc = parseYaml(text); } catch (err) {
    if (err instanceof UnsupportedYaml) return fail(err.line, err.message);
    throw err;
  }
  if (doc.type !== 'map') return fail(1, 'top level is not a mapping');
  for (const [id, check] of Object.entries(RULES)) {
    const opts = config.rules[id];
    if (!opts.enabled) continue;
    check(doc, opts, (line, message) => out.push({ file, line, rule: id, severity: opts.severity, message }));
  }
  return out.sort((a, b) => a.line - b.line);
}

/**
 * Check every .yml and .yaml file directly inside `dir`.
 * @param {string} dir
 * @param {object} config resolved config
 * @returns {{files:string[], violations:object[]}}
 */
export function checkWorkflows(dir, config) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`workflow directory not found: ${dir}`);
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f)).sort();
  const violations = [];
  for (const f of files) violations.push(...checkWorkflowText(readFileSync(join(dir, f), 'utf8'), join(dir, f), config));
  return { files, violations };
}
