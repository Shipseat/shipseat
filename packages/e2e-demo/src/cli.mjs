// Command line: `init | list | validate | run | coverage`. Returns an exit code.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createLogger } from '@shipseat/log';
import { DEFAULT_CONFIG_FILE, loadConfig } from './config.mjs';
import { computeCoverage, loadCoverage } from './coverage.mjs';
import { initProject } from './init.mjs';
import { runSuite } from './runner.mjs';
import { loadSceneFiles, validateScenes } from './scene.mjs';

export const COMMANDS = ['init', 'list', 'validate', 'run', 'coverage'];

const OPTIONS = {
  config: { type: 'string', default: DEFAULT_CONFIG_FILE },
  tag: { type: 'string', multiple: true, default: [] },
  scene: { type: 'string', multiple: true, default: [] },
  bail: { type: 'boolean', default: false },
  parallel: { type: 'string' },
  dir: { type: 'string' },
  'dry-run': { type: 'boolean', default: false },
};

/** JSON lines on stdout, plus a file when SHIPSEAT_LOG_DIR is set. */
export function defaultLogger(env = process.env) {
  return createLogger({ repo: env.SHIPSEAT_REPO ?? 'shipseat', component: 'e2e-demo', runId: env.SHIPSEAT_RUN_ID, file: env.SHIPSEAT_LOG_DIR && join(env.SHIPSEAT_LOG_DIR, 'e2e-demo.jsonl') });
}

function loadValidScenes(config) {
  const entries = loadSceneFiles(config.scenesDir);
  const errors = validateScenes(entries);
  if (errors.length) throw new Error(`${errors.length} scene problem(s), first: ${errors[0]}`);
  return entries.map((e) => e.scene);
}

/** Print the coverage report through the logger. Returns { ok, report } (ok = no unknown ids and at least minCoveragePercent). */
export function reportCoverage(config, scenes, log) {
  const report = computeCoverage(loadCoverage(config.coverageFile), scenes);
  for (const a of report.areas) {
    log.info('e2e-demo.coverage.area', `${a.area}: ${a.covered.length}/${a.covered.length + a.uncovered.length} covered`, { area: a.area });
    for (const f of a.uncovered) log.warn('e2e-demo.coverage.uncovered', `${f.id} (${a.area}): ${f.title}: no scene covers it`, { feature: f.id, area: a.area });
  }
  for (const u of report.unknown) log.error('e2e-demo.coverage.unknown', `scene ${u.scene} covers unknown feature ${u.feature}`, { scene: u.scene, feature: u.feature });
  const under = report.percent < config.minCoveragePercent;
  const text = `${report.covered}/${report.total} features covered (${report.percent.toFixed(1)}%), minimum ${config.minCoveragePercent}%`;
  log[under || report.unknown.length ? 'error' : 'info']('e2e-demo.coverage.summary', text, { covered: report.covered, total: report.total });
  return { ok: !under && !report.unknown.length, report };
}

/**
 * Run one command.
 * @param {string} command one of COMMANDS
 * @param {string[]} argv flags after the command name
 * @returns {Promise<number>} exit code: 0 ok, 1 failed or refused
 */
export async function runCommand(command, argv, log = defaultLogger(), env = process.env) {
  if (!COMMANDS.includes(command)) { log.error('e2e-demo.usage', `unknown command ${command}; use one of ${COMMANDS.join(', ')}`); return 1; }
  try {
    const { values } = parseArgs({ args: argv, options: OPTIONS, strict: true });
    if (command === 'init') {
      initProject({ dir: values.dir ?? process.cwd(), dryRun: values['dry-run'], log });
      return 0;
    }
    const config = loadConfig(values.config);
    const scenes = () => loadValidScenes(config);

    if (command === 'list') {
      for (const s of scenes()) log.info('e2e-demo.scene', `${s.id}: ${s.title}`, { tags: s.tags ?? [], covers: s.covers ?? [] });
      return 0;
    }
    if (command === 'validate') {
      await log.action('e2e-demo.validate', async () => {
        const entries = loadSceneFiles(config.scenesDir);
        const coverage = existsSync(config.coverageFile) ? loadCoverage(config.coverageFile) : undefined;
        const errors = validateScenes(entries, coverage);
        if (!coverage && entries.some((e) => e.scene?.covers?.length)) errors.push(`coverage file ${config.coverageFile} not found but scenes declare covers`);
        for (const m of errors) log.error('e2e-demo.validate.problem', m);
        if (errors.length) throw new Error(`${errors.length} problem(s) in ${entries.length} scene file(s)`);
      });
      return 0;
    }
    if (command === 'coverage') {
      const { ok } = reportCoverage(config, scenes(), log);
      return ok ? 0 : 1;
    }
    const parallel = values.parallel === undefined ? undefined : Number(values.parallel);
    if (parallel !== undefined && !(Number.isInteger(parallel) && parallel >= 1 && parallel <= 32)) throw new Error(`--parallel must be an integer from 1 to 32, got ${values.parallel}`);
    const out = await runSuite(config, { log, env, tags: values.tag, sceneIds: values.scene, bail: values.bail, parallel });
    return out.exitCode;
  } catch (err) {
    log.error('e2e-demo.error', err.message);
    return 1;
  }
}

/** Entry for the `src/bin/*.mjs` command files. */
export async function cli(command) {
  process.exitCode = await runCommand(command, process.argv.slice(2));
}
