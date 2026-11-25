// The bounded loop: gates, claim, branch, worker, verify, deliver, record. One unit of work per run by default.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertShape, isProviderError } from '@shipseat/hub';
import { renderBranch } from './config.mjs';
import { validateReport, validateTask } from './schema.mjs';
import { buildEnv, lastLine, runCommand } from './exec.mjs';
import { acquireLock, inWindow, lockState, releaseLock, stopRequested } from './gates.mjs';

/** A failed attempt: names the stage, carries the exact error line and the worker's notes. */
class AttemptFailure extends Error {
  constructor(stage, errorLine, notes = []) {
    super(errorLine);
    this.stage = stage;
    this.errorLine = errorLine;
    this.notes = notes;
  }
}

const HINTS = {
  worker: 'Read the worker output and report of the last attempt, then run the worker by hand on the branch.',
  report: 'Check that the worker writes a valid report file (see the README for the schema).',
  verify: 'Run the failing verify command by hand on the branch and fix what it reports.',
  prepare: 'Check the source control provider and the branch name template.',
  deliver: 'Check the change review provider, then open the change by hand from the branch.',
  internal: 'Check the run log for the failing step.',
};

/** Whether the tracker can claim atomically. @returns {boolean} */
export function hasAtomicClaim(tracker) {
  try { assertShape('workTracker', tracker, ['atomic-claim']); return true; } catch { return false; }
}

/** Gate checks in order. Returns the first block, or null. Only `acquire` has a side effect (the lock). */
async function checkGates({ config, providers, now, runId, acquire }) {
  const { workTracker, sourceControl, getQuota, checkWorkingTree } = providers;
  const state = { lockHeld: false };
  const block = (gate, reason, fatal = false) => ({ gate, reason, fatal, state });
  if (!hasAtomicClaim(workTracker) && !config.allowUnsafeClaim) return block('claim-capability', 'work tracker lacks atomic-claim; set allowUnsafeClaim to run anyway', true);
  if (stopRequested(config.stopFile)) return block('kill-switch', `stop file present: ${config.stopFile}`);
  if (!inWindow(now, config.windowStart, config.windowEnd)) return block('window', `outside ${config.windowStart}-${config.windowEnd} UTC`);
  if (acquire) {
    const r = acquireLock(config.lockFile, { staleSeconds: config.lockStaleSeconds, runId, now });
    if (!r.ok) return block('lock', `lock held (age ${r.state?.ageSeconds ?? '?'}s): ${config.lockFile}`);
    state.lockHeld = true;
    state.tookOver = r.tookOver;
  } else {
    const l = lockState(config.lockFile, config.lockStaleSeconds, now);
    if (l.held && !l.stale) return block('lock', `lock held (age ${l.ageSeconds}s): ${config.lockFile}`);
  }
  const quota = await quotaGate(config, getQuota);
  if (quota) return { ...quota, fatal: false, state };
  try { await sourceControl.getRef(config.baseBranch); } catch (err) { return { ...block('base', `base branch ${config.baseBranch} not readable: ${err.message}`), state }; }
  if (checkWorkingTree) {
    let tree;
    try { tree = await checkWorkingTree(); } catch (err) { tree = { clean: false, detail: err.message }; }
    if (!tree?.clean) return { ...block('working-tree', `working tree not clean${tree?.detail ? `: ${tree.detail}` : ''}`), state };
  }
  return { gate: null, state };
}

async function quotaGate(config, getQuota) {
  if (!getQuota) return null;
  let used;
  try { used = (await getQuota()).usedPercent; } catch (err) { return { gate: 'quota', reason: `quota unavailable: ${err.message}` }; }
  if (typeof used !== 'number' || Number.isNaN(used)) return { gate: 'quota', reason: 'quota unavailable: usedPercent is not a number' };
  return used > config.maxQuotaPercent ? { gate: 'quota', reason: `quota used ${used}% is above ${config.maxQuotaPercent}%` } : null;
}

const firstClaimable = async (config, tracker) => (await tracker.listItems({ labels: [config.claimLabel], state: 'open', limit: 1 })).items[0] ?? null;

/**
 * What would run now and which gate blocks it. No side effects.
 * @returns {Promise<{wouldRun: boolean, gate: string|null, reason: string, itemId: string|null}>}
 */
export async function plan({ config, providers, now = new Date() }) {
  const g = await checkGates({ config, providers, now, runId: 'plan', acquire: false });
  if (g.gate) return { wouldRun: false, gate: g.gate, reason: g.reason, itemId: null };
  const item = await firstClaimable(config, providers.workTracker);
  if (!item) return { wouldRun: false, gate: 'no-item', reason: `no open item labelled ${config.claimLabel}`, itemId: null };
  return { wouldRun: true, gate: null, reason: 'ready', itemId: item.id };
}

async function claim(config, tracker, item) {
  if (hasAtomicClaim(tracker)) {
    try { return (await tracker.claim(item.id, config.owner)).ok; } catch (err) { if (isProviderError(err, 'conflict')) return false; throw err; }
  }
  try { await tracker.updateItem(item.id, { state: 'claimed' }, { expectedRevision: item.revision }); return true; } catch (err) {
    if (isProviderError(err, 'stale') || isProviderError(err, 'conflict')) return false;
    throw err;
  }
}

const giveBack = (config, tracker, id) => (hasAtomicClaim(tracker) ? tracker.release(id, config.owner) : tracker.updateItem(id, { state: 'open' }));

function safeFiles(repoDir, files) {
  return files.map((f) => {
    const abs = resolve(repoDir, f);
    const rel = relative(resolve(repoDir), abs);
    if (!f || isAbsolute(f) || !rel || rel.startsWith('..') || isAbsolute(rel)) throw new AttemptFailure('report', `filesChanged path escapes the repository: ${f}`);
    return { path: rel.split('\\').join('/'), abs };
  });
}

async function runWorker({ config, item, branch, attempt, log, env }) {
  const workDir = mkdtempSync(join(tmpdir(), 'night-train-'));
  try {
    const taskFile = join(workDir, 'task.json');
    const reportFile = join(workDir, 'report.json');
    const task = { item: { id: item.id, title: item.title, body: item.body, labels: item.labels }, branch, attempt, constraints: { maxAttempts: config.maxAttempts, timeoutMs: config.worker.timeoutMs, baseBranch: config.baseBranch, protectedBranches: config.protectedBranches, repoDir: resolve(config.repoDir) } };
    const bad = validateTask(task);
    if (bad.length) throw new AttemptFailure('internal', `task invalid: ${bad.join('; ')}`);
    writeFileSync(taskFile, JSON.stringify(task, null, 2));
    const fill = (a) => a.replaceAll('{task}', taskFile).replaceAll('{report}', reportFile).replaceAll('{workdir}', workDir).replaceAll('{cwd}', process.cwd());
    const res = await log.action('night-train.worker', () => runCommand({
      command: config.worker.command, args: config.worker.args.map(fill), cwd: workDir,
      env: buildEnv(config.worker.env, env, { NIGHT_TRAIN_TASK: taskFile, NIGHT_TRAIN_REPORT: reportFile }), timeoutMs: config.worker.timeoutMs,
    }), { itemId: item.id, attempt });
    const report = readReport(reportFile);
    const notes = report.value?.attemptNotes ?? [];
    if (res.error) throw new AttemptFailure('worker', `worker could not start: ${res.error}`, notes);
    if (res.timedOut) throw new AttemptFailure('worker', `worker timed out after ${config.worker.timeoutMs}ms and was killed`, notes);
    if (res.code !== 0) throw new AttemptFailure('worker', lastLine(res.stderr) || lastLine(res.stdout) || `worker exited with code ${res.code}`, notes);
    if (report.error) throw new AttemptFailure('report', report.error);
    if (report.value.outcome === 'failed') throw new AttemptFailure('worker', report.value.summary, notes);
    return report.value;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function readReport(file) {
  if (!existsSync(file)) return { error: 'worker wrote no report file' };
  let value;
  try { value = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { return { error: `report is not valid JSON: ${err.message}` }; }
  const errors = validateReport(value);
  if (errors.length) return { error: `report invalid: ${errors.join('; ')}`, value: undefined };
  return { value };
}

async function verify({ config, log, env, notes }) {
  for (const v of config.verifyCommands) {
    const label = [v.command, ...v.args].join(' ');
    const res = await log.action('night-train.verify', () => runCommand({
      command: v.command, args: v.args, cwd: resolve(config.repoDir), env: buildEnv(config.worker.env, env), timeoutMs: v.timeoutMs ?? config.verifyTimeoutMs,
    }), { command: v.command });
    if (res.error) throw new AttemptFailure('verify', `verify command could not start (${label}): ${res.error}`, notes);
    if (res.timedOut) throw new AttemptFailure('verify', `verify command timed out and was killed: ${label}`, notes);
    if (res.code !== 0) throw new AttemptFailure('verify', `verify failed (${label}, exit ${res.code}): ${lastLine(res.stderr) || lastLine(res.stdout)}`, notes);
  }
}

async function deliver({ config, providers, item, branch, report, attempt }) {
  const { sourceControl, changeReview, workTracker } = providers;
  const files = safeFiles(config.repoDir, report.filesChanged);
  const changes = files.map((f) => (existsSync(f.abs) ? { op: 'upsert', path: f.path, content: readFileSync(f.abs, 'utf8') } : { op: 'delete', path: f.path }));
  await sourceControl.commitFiles(branch, changes, `night-train: item ${item.id}`);
  const body = [report.summary, '', `Item: ${item.id}, attempt ${attempt}.`, ...report.attemptNotes.map((n) => `- ${n}`)].join('\n');
  const change = await changeReview.openChange({ head: branch, base: config.baseBranch, title: item.title, body });
  await changeReview.setLabels(change.id, config.labels.change);
  await workTracker.addComment(item.id, `night-train delivered ${config.changeLinkTemplate.replaceAll('{changeId}', change.id).replaceAll('{branch}', branch)}. A human must review it.`);
  await workTracker.updateItem(item.id, { state: config.states.delivered });
  return change;
}

function needsHumanComment(rec, maxAttempts) {
  const last = rec.history.at(-1);
  const lines = [
    `night-train stopped after ${rec.attempts} of ${maxAttempts} allowed attempts. This item needs a human.`,
    `What failed: stage ${last.stage}, attempt ${last.attempt}, branch ${last.branch}.`,
    `Error: ${last.errorLine}`,
    'What each attempt tried:',
  ];
  for (const h of rec.history) {
    lines.push(`- Attempt ${h.attempt} (${h.stage}): ${h.errorLine}`);
    for (const n of h.notes) lines.push(`  - ${n}`);
  }
  lines.push(`Look next: ${HINTS[last.stage] ?? HINTS.internal}`);
  return lines.join('\n');
}

async function notify(providers, config, log, text) {
  try { await providers.notifier.notify({ channel: config.notifyChannel, text }); } catch (err) { log.warn('night-train.notify.fail', `notification failed: ${err.message}`); }
}

async function processItem({ config, providers, item, log, env }) {
  const { workTracker, statusStore } = providers;
  const key = `${config.statusKey}/item/${item.id}`;
  const rec = (await statusStore.get(key))?.value ?? { attempts: 0, history: [] };
  const attempt = rec.attempts + 1;
  const branch = renderBranch(config.branchTemplate, item.id, attempt);
  let notes = [];
  try {
    if (config.protectedBranches.includes(branch)) throw new AttemptFailure('prepare', `branch name ${branch} is a protected branch`);
    await log.action('night-train.branch', () => providers.sourceControl.createBranch(branch, config.baseBranch), { itemId: item.id, branch })
      .catch((err) => { throw new AttemptFailure('prepare', `cannot create branch ${branch}: ${err.message}`); });
    const report = await runWorker({ config, item, branch, attempt, log, env });
    notes = report.attemptNotes;
    await verify({ config, log, env, notes });
    if (!report.filesChanged.length) throw new AttemptFailure('report', 'worker reported done with no files changed', notes);
    const change = await log.action('night-train.deliver', () => deliver({ config, providers, item, branch, report, attempt }), { itemId: item.id, branch });
    await notify(providers, config, log, `night-train delivered item ${item.id} as change ${change.id}`);
    return { outcome: 'delivered', reason: `change ${change.id} opened` };
  } catch (err) {
    const f = err instanceof AttemptFailure ? err : new AttemptFailure('internal', err.message);
    rec.attempts = attempt;
    rec.history.push({ attempt, stage: f.stage, errorLine: f.errorLine, notes: f.notes.length ? f.notes : notes, branch });
    await statusStore.put(key, rec);
    log.error('night-train.attempt.fail', `attempt ${attempt} failed at ${f.stage}: ${f.errorLine}`, { itemId: item.id, attempt, stage: f.stage });
    if (attempt >= config.maxAttempts) {
      await workTracker.addComment(item.id, needsHumanComment(rec, config.maxAttempts));
      await workTracker.updateItem(item.id, { state: config.states.needsHuman });
      await notify(providers, config, log, `night-train: item ${item.id} needs a human after ${attempt} failed attempts (${f.stage})`);
      return { outcome: 'needs-human', reason: `${f.stage}: ${f.errorLine}` };
    }
    await giveBack(config, workTracker, item.id);
    await notify(providers, config, log, `night-train: attempt ${attempt} of ${config.maxAttempts} failed for item ${item.id} (${f.stage}); claim released`);
    return { outcome: 'failed', reason: `${f.stage}: ${f.errorLine}` };
  }
}

/**
 * One run. Without `execute` it only plans. Always leaves a status document and a log line.
 * @param {{config: object, providers: object, log: object, execute?: boolean, now?: Date, env?: object}} ctx
 * @returns {Promise<{code: number, outcome: string, reason: string, itemId: string|null, items: string[]}>}
 */
export async function run({ config, providers, log, execute = false, now = new Date(), env = process.env }) {
  if (!execute) {
    const p = await plan({ config, providers, now });
    log.info('night-train.dry-run', p.wouldRun ? `would run item ${p.itemId}; pass --execute to run` : `would skip at gate ${p.gate}: ${p.reason}`, { ...p });
    return { code: 0, outcome: 'dry-run', reason: p.reason, itemId: p.itemId, items: [] };
  }
  const runId = log.runId ?? randomUUID();
  const startedAt = now.toISOString();
  const result = { outcome: 'skipped', reason: '', itemId: null, items: [] };
  let lockHeld = false;
  try {
    const g = await checkGates({ config, providers, now, runId, acquire: true });
    lockHeld = g.state.lockHeld;
    if (g.state.tookOver) log.warn('night-train.lock.takeover', `took over a stale lock: ${config.lockFile}`);
    if (g.gate) {
      Object.assign(result, { outcome: g.fatal ? 'refused' : 'skipped', reason: `${g.gate}: ${g.reason}` });
      log[g.fatal ? 'error' : 'info']('night-train.gate', result.reason, { gate: g.gate });
    } else {
      await loop({ config, providers, log, env, result });
    }
  } catch (err) {
    Object.assign(result, { outcome: 'error', reason: err.message });
    log.error('night-train.run.fail', err.message);
  } finally {
    if (lockHeld) releaseLock(config.lockFile, runId);
  }
  const doc = { id: runId, startedAt, endedAt: new Date().toISOString(), outcome: result.outcome, itemId: result.itemId, items: result.items, reason: result.reason };
  let recorded = true;
  try { await providers.statusStore.put(`${config.statusKey}/lastRun`, doc); } catch (err) { recorded = false; log.error('night-train.status.fail', `cannot write lastRun: ${err.message}`); }
  log.info('night-train.run.end', `${result.outcome}: ${result.reason}`, { outcome: result.outcome, itemId: result.itemId });
  const ok = result.outcome === 'delivered' || result.outcome === 'skipped';
  return { code: ok && recorded ? 0 : 1, ...result };
}

async function loop({ config, providers, log, env, result }) {
  for (let n = 0; n < config.maxItemsPerRun; n++) {
    if (n > 0) {
      const q = await quotaGate(config, providers.getQuota);
      if (q) { result.reason = `${q.gate}: ${q.reason}`; return; }
    }
    const item = await firstClaimable(config, providers.workTracker);
    if (!item) {
      if (n === 0) Object.assign(result, { outcome: 'skipped', reason: `no-item: no open item labelled ${config.claimLabel}` });
      return;
    }
    if (!(await claim(config, providers.workTracker, item))) {
      log.info('night-train.claim.conflict', `item ${item.id} was claimed by someone else; ending run`, { itemId: item.id });
      if (n === 0) Object.assign(result, { outcome: 'skipped', reason: `claim-conflict: item ${item.id} already claimed` });
      return;
    }
    log.info('night-train.claim.ok', `claimed item ${item.id}`, { itemId: item.id });
    result.itemId = item.id;
    result.items.push(item.id);
    const r = await processItem({ config, providers, item, log, env });
    Object.assign(result, r);
    if (r.outcome !== 'delivered') return;
  }
}
