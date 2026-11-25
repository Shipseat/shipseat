// Command implementations. Each returns an exit code and logs through the injected logger.
// Exit codes: 0 approve (or check ok), 1 error, 2 block, 3 needs-human, 4 stale (nothing posted).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { assertShape } from '@shipseat/hub';
import { loadConfig } from './config.mjs';
import { RULES } from './decide.mjs';
import { runPanel, submitPanel, validateChange } from './panel.mjs';
import { loadTemplate } from './prompt.mjs';

export const EXIT = Object.freeze({ approve: 0, error: 1, block: 2, 'needs-human': 3, stale: 4 });

/** Parse `--name value` and `--flag` arguments. Unknown flags are errors. */
export function parseArgs(argv, { values = [], flags = [] } = {}) {
  const out = { positional: [], values: {}, flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out.positional.push(a); continue; }
    const name = a.slice(2);
    if (flags.includes(name)) out.flags[name] = true;
    else if (values.includes(name)) {
      if (i + 1 >= argv.length) throw new Error(`--${name} needs a value`);
      out.values[name] = argv[++i];
    } else throw new Error(`unknown option ${a}`);
  }
  return out;
}

function readText(file, what) {
  try { return readFileSync(file, 'utf8'); } catch (err) { throw new Error(`cannot read ${what} ${file}: ${err.message}`); }
}

function readChange(file) {
  let change;
  try { change = JSON.parse(readText(file, 'change file')); } catch (err) { throw new Error(err.message.startsWith('cannot read') ? err.message : `change file ${file} is not valid JSON: ${err.message}`); }
  const errors = validateChange(change);
  if (errors.length) throw new Error(`change file ${file}: ${errors.join('; ')}`);
  return change;
}

async function loadProviders(file, config, log) {
  let mod;
  try { mod = await import(pathToFileURL(resolve(file)).href); } catch (err) { throw new Error(`cannot load providers module ${file}: ${err.message}`); }
  if (typeof mod.createProviders !== 'function') throw new Error(`providers module ${file} must export createProviders({ config, log })`);
  return mod.createProviders({ config, log });
}

async function diffText(values, change, providers) {
  if (values['diff-file']) return readText(values['diff-file'], 'diff file');
  if (values.base) {
    if (typeof providers?.sourceControl?.diff !== 'function') throw new Error('--base needs a sourceControl provider with diff() from the providers module');
    return providers.sourceControl.diff(values.base, change.headSha);
  }
  throw new Error('give --diff-file <file> or --base <ref>');
}

/** Shared by review and submit. */
async function prepare(argv, log, extraFlags = []) {
  const { values, flags } = parseArgs(argv, { values: ['config', 'change', 'diff-file', 'base', 'providers'], flags: extraFlags });
  if (!values.change || !values.providers) throw new Error('--change <json file> and --providers <module> are required');
  const config = loadConfig(values.config);
  const change = readChange(values.change);
  const providers = await loadProviders(values.providers, config, log);
  const diff = await diffText(values, change, providers);
  return { config, change, providers, diff, flags };
}

const report = (log, r) => log.info('review.result', `change ${r.changeId} at ${r.headSha}: ${r.decision}`, { decision: r.decision, reasons: r.reasons, reviewers: r.verdicts.map((v) => ({ id: v.reviewerId, status: v.status, verdict: v.verdict ?? null })) });

/** review --change file (--diff-file file | --base ref) --providers module [--config file] */
export async function reviewCommand(argv, { log }) {
  const { config, change, providers, diff } = await prepare(argv, log);
  const result = await runPanel({ change, diff, config, providers, log });
  report(log, result);
  return EXIT[result.decision];
}

/** submit: review, then post. Same options as review, plus --dry-run. */
export async function submitCommand(argv, { log }) {
  const { config, change, providers, diff, flags } = await prepare(argv, log, ['dry-run']);
  const result = await submitPanel({ change, diff, config, providers, log, dryRun: Boolean(flags['dry-run']) });
  report(log, result);
  if (result.stale) return EXIT.stale;
  log.info('submit.result', result.posted ? `posted on change ${change.id}` : 'nothing posted (dry run)', { posted: result.posted });
  return EXIT[result.decision];
}

/** rules */
export async function rulesCommand(argv, { log }) {
  parseArgs(argv);
  for (const [name, text] of Object.entries(RULES)) log.info('rules.item', `${name}: ${text}`, { rule: name });
  return 0;
}

/** check [--config file] [--providers module] */
export async function checkCommand(argv, { log }) {
  const { values } = parseArgs(argv, { values: ['config', 'providers'] });
  const config = loadConfig(values.config);
  const errors = [];
  if (!config.reviewers.length) errors.push('no reviewers configured');
  try { loadTemplate(config.promptFile); } catch (err) { errors.push(err.message); }
  if (values.providers) {
    const providers = await loadProviders(values.providers, config, log);
    for (const r of config.reviewers) {
      try {
        if (!providers?.llm?.[r.provider]) throw new Error('no such provider');
        assertShape('llm', providers.llm[r.provider]);
      } catch (err) { errors.push(`reviewer ${r.id}: provider ${r.provider}: ${err.message}`); }
    }
  } else log.warn('check.providers.skipped', 'no --providers module given; provider names were not checked');
  for (const e of errors) log.error('check.invalid', e);
  if (!errors.length) log.info('check.ok', `${config.reviewers.length} reviewers, rule ${config.rule}`, { reviewers: config.reviewers.length, rule: config.rule });
  return errors.length ? EXIT.error : 0;
}

const COMMANDS = { review: reviewCommand, submit: submitCommand, rules: rulesCommand, check: checkCommand };

/** Entry for the files in src/cmd: build the logger from the Shipseat environment, run, set the exit code. */
export async function cliMain(name, argv = process.argv.slice(2), env = process.env) {
  const log = createLogger({
    repo: env.SHIPSEAT_REPO ?? 'shipseat',
    component: `review-panel.${name}`,
    runId: env.SHIPSEAT_RUN_ID,
    file: env.SHIPSEAT_LOG_DIR && resolve(env.SHIPSEAT_LOG_DIR, 'review-panel.jsonl'),
  });
  try {
    process.exitCode = await COMMANDS[name](argv, { log });
  } catch (err) {
    log.error(`${name}.fail`, err.message);
    process.exitCode = EXIT.error;
  }
}
