// Runs scenes: fresh context per scene, step and scene timeouts, retries (flaky), cleanup, bail, parallel.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkExpect, describeFailure, getPath, interpolate, redactFailure, redactValue, UnresolvedReference } from './assert.mjs';
import { createHttpDriver } from './drivers/http.mjs';
import { loadSceneFiles, validateScenes } from './scene.mjs';

/** Build the driver named by config.driver. */
export function createDriver(config, options) {
  if (config.driver === 'http') return createHttpDriver(config, options);
  throw new Error(`unknown driver ${config.driver}`);
}

async function loadActions(scene, config) {
  if (!scene.module) return {};
  const file = join(config.scenesDir, scene.module);
  const mod = await import(pathToFileURL(file).href).catch((err) => { throw new Error(`cannot load module ${file}: ${err.message}`); });
  const actions = mod.actions ?? {};
  for (const [name, fn] of Object.entries(actions)) if (typeof fn !== 'function') throw new Error(`module ${file}: actions.${name} is not a function`);
  return actions;
}

async function callWithLimits(step, action, ctx, lim) {
  const ms = step.timeoutMs ?? lim.config.timeoutMs;
  const ctl = new AbortController();
  ctx.signal = lim.sceneSignal ? AbortSignal.any([ctl.signal, lim.sceneSignal]) : ctl.signal;
  let timer;
  const stepTimeout = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Error(`timed out after ${ms} ms`)); }, ms); });
  const call = (async () => {
    const custom = lim.actions[action.name];
    return custom ? custom(action.args ?? {}, ctx) : lim.driver.call({ ...step, action }, ctx);
  })();
  try {
    return await Promise.race([call, stepTimeout, ...(lim.sceneTimeout ? [lim.sceneTimeout] : [])]);
  } finally {
    clearTimeout(timer);
    call.catch(() => {});
  }
}

async function runStep(step, ctx, lim) {
  const t0 = Date.now();
  const record = (status, extra = {}) => ({ id: step.id, status, durationMs: Date.now() - t0, ...extra });
  try {
    const action = interpolate(step.action, ctx.vars);
    const result = await callWithLimits(step, action, ctx, lim);
    const failures = interpolate(step.expect ?? [], ctx.vars).map((x) => checkExpect(result, x)).filter(Boolean);
    if (failures.length) {
      const safe = failures.map((f) => redactFailure(f, ctx.secrets));
      return record('failed', { failures: safe, error: `step ${step.id}: ${safe.map(describeFailure).join('; ')}` });
    }
    for (const [name, path] of Object.entries(step.save ?? {})) {
      const found = getPath(result, path);
      if (!found.found) throw new Error(`save ${name}: path ${path} not found in result`);
      ctx.vars[name] = found.value;
    }
    return record('passed');
  } catch (err) {
    const error = redactValue(`step ${step.id}: ${err.message}`, ctx.secrets);
    // A cleanup step that needs a value no earlier step saved has nothing to clean up.
    return lim.cleanup && err instanceof UnresolvedReference ? record('skipped', { error }) : record('failed', { error });
  }
}

async function attempt(scene, o) {
  const ctx = { runId: o.runId, config: o.config, vars: { runId: o.runId }, secrets: [], signal: undefined };
  const steps = [];
  const cleanup = [];
  let error;
  let ready = false;
  let sceneTimeout;
  let timer;
  const sceneCtl = new AbortController();
  if (scene.timeoutMs) {
    sceneTimeout = new Promise((_, reject) => { timer = setTimeout(() => { sceneCtl.abort(); reject(new Error(`scene ${scene.id} timed out after ${scene.timeoutMs} ms`)); }, scene.timeoutMs); });
    sceneTimeout.catch(() => {});
  }
  let actions = {};
  try {
    await o.driver.setup?.(ctx);
    ready = true;
    actions = await loadActions(scene, o.config);
  } catch (err) {
    error = redactValue(`scene ${scene.id}: setup failed: ${err.message}`, ctx.secrets);
  }
  const lim = { config: o.config, driver: o.driver, actions, sceneTimeout, sceneSignal: sceneCtl.signal };
  for (const step of scene.steps) {
    if (error) { steps.push({ id: step.id, status: 'skipped', durationMs: 0 }); continue; }
    const rec = await runStep(step, ctx, lim);
    steps.push(rec);
    if (rec.status === 'failed') error = rec.error;
  }
  clearTimeout(timer);
  if (ready) {
    const cleanLim = { config: o.config, driver: o.driver, actions, cleanup: true };
    for (const step of scene.cleanup ?? []) {
      const rec = await runStep(step, ctx, cleanLim);
      cleanup.push(rec);
      if (rec.status === 'failed') error ??= `cleanup ${rec.error}`;
    }
    try { await o.driver.teardown?.(ctx); } catch (err) { error ??= redactValue(`scene ${scene.id}: teardown failed: ${err.message}`, ctx.secrets); }
  }
  return { ok: !error, steps, cleanup, error };
}

/**
 * Run one scene with retries. status: passed, failed, or flaky (passed only after a retry).
 * @param {object} scene a validated scene
 * @param {{driver: object, config: object, runId: string, log: object}} o
 */
export async function runScene(scene, o) {
  const retries = scene.retries ?? o.config.retries;
  const t0 = Date.now();
  let last;
  let firstFailure;
  let attempts = 0;
  do {
    attempts += 1;
    last = await attempt(scene, o);
    if (!last.ok) firstFailure ??= last.error;
  } while (!last.ok && attempts <= retries);
  const status = !last.ok ? 'failed' : attempts > 1 ? 'flaky' : 'passed';
  const result = { id: scene.id, title: scene.title, status, attempts, durationMs: Date.now() - t0, steps: last.steps, cleanup: last.cleanup };
  if (last.error) result.error = last.error;
  if (status === 'flaky') result.firstFailure = firstFailure;
  const extra = { sceneId: scene.id, attempts, durationMs: result.durationMs };
  if (status === 'failed') o.log.error('e2e-demo.scene.fail', last.error, extra);
  else if (status === 'flaky') o.log.warn('e2e-demo.scene.flaky', `${scene.id} passed on attempt ${attempts}; first failure: ${firstFailure}`, extra);
  else o.log.info('e2e-demo.scene.pass', scene.id, extra);
  return result;
}

/** Run scenes in order, or `parallel` at a time. Results keep scene order. With bail, no new scene starts after a failure. */
export async function runAll(scenes, o) {
  const results = new Array(scenes.length);
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < scenes.length) {
      const i = next;
      next += 1;
      results[i] = await runScene(scenes[i], o);
      if (o.bail && results[i].status === 'failed') stopped = true;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(o.parallel ?? 1, scenes.length)) }, worker));
  scenes.forEach((s, i) => { results[i] ??= { id: s.id, title: s.title, status: 'skipped', attempts: 0, durationMs: 0, steps: [], cleanup: [] }; });
  return results;
}

/** Count results by status. */
export function summarize(results, durationMs) {
  const count = (status) => results.filter((r) => r.status === status).length;
  return { total: results.length, passed: count('passed'), failed: count('failed'), flaky: count('flaky'), skipped: count('skipped'), durationMs };
}

/**
 * Load, validate, select and run the scenes of a config; write the results file.
 * Throws on problems that stop the run (bad scenes, unknown id, nothing selected). Scene failures are in the result.
 * @param {object} config resolved config
 * @param {{log: object, env?: object, driver?: object, tags?: string[], sceneIds?: string[], bail?: boolean, parallel?: number}} opts
 * @returns {Promise<{summary: object, results: object[], exitCode: number, resultsFile: string}>}
 */
export async function runSuite(config, opts) {
  const { log, env = process.env, tags = [], sceneIds = [], bail = false } = opts;
  const out = await log.action('e2e-demo.run', async () => {
    const entries = loadSceneFiles(config.scenesDir);
    const errors = validateScenes(entries);
    for (const m of errors) log.error('e2e-demo.scene.invalid', m);
    if (errors.length) throw new Error(`${errors.length} scene problem(s), first: ${errors[0]}`);
    let scenes = entries.map((e) => e.scene);
    for (const id of sceneIds) if (!scenes.some((s) => s.id === id)) throw new Error(`unknown scene id ${id}; known: ${scenes.map((s) => s.id).join(', ')}`);
    if (sceneIds.length) scenes = scenes.filter((s) => sceneIds.includes(s.id));
    if (tags.length) scenes = scenes.filter((s) => (s.tags ?? []).some((t) => tags.includes(t)));
    if (!scenes.length) throw new Error(`no scenes selected in ${config.scenesDir}${tags.length ? ` for tags ${tags.join(', ')}` : ''}`);
    const driver = opts.driver ?? createDriver(config, { env });
    const t0 = Date.now();
    const results = await runAll(scenes, { driver, config, log, runId: log.runId, bail, parallel: opts.parallel ?? config.parallel });
    return { results, summary: summarize(results, Date.now() - t0) };
  });
  const { results, summary } = out;
  mkdirSync(dirname(config.resultsFile), { recursive: true });
  writeFileSync(config.resultsFile, `${JSON.stringify({ runId: log.runId, finishedAt: new Date().toISOString(), summary, scenes: results }, null, 2)}\n`);
  // The log redacts any key containing "pass", so the passed count is logged as succeeded.
  const logFields = { scenes: summary.total, succeeded: summary.passed, failed: summary.failed, flaky: summary.flaky, skipped: summary.skipped, resultsFile: config.resultsFile };
  const failed = summary.failed > 0 || (config.failOnFlaky && summary.flaky > 0);
  const text = `${summary.passed} passed, ${summary.failed} failed, ${summary.flaky} flaky, ${summary.skipped} skipped in ${summary.durationMs} ms`;
  if (failed) log.error('e2e-demo.run.summary', text, logFields);
  else if (summary.flaky) log.warn('e2e-demo.run.summary', `${text} (flaky scenes pass only after a retry; set failOnFlaky to fail on them)`, logFields);
  else log.info('e2e-demo.run.summary', text, logFields);
  return { summary, results, exitCode: failed ? 1 : 0, resultsFile: config.resultsFile };
}
