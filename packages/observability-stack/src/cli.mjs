// Command dispatch: init, render, up, down, ship, smoke. Exit code 1 on any failure.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';
import { CONFIG_FILE, loadConfig } from './config.mjs';
import { init } from './init.mjs';
import { render } from './render.mjs';
import { compose } from './stack.mjs';
import { ship, smoke } from './shipper.mjs';

export const COMMANDS = ['init', 'render', 'up', 'down', 'ship', 'smoke'];

/** Parse `--config <path>`, `--dry-run`, `--once`, `--timeout <seconds>`. Unknown flags are errors. */
export function parseArgs(argv) {
  const o = { config: CONFIG_FILE, dryRun: false, once: false, timeout: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') o.dryRun = true;
    else if (a === '--once') o.once = true;
    else if (a === '--config' || a === '--timeout') {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      if (a === '--config') o.config = v;
      else if (!(Number(v) > 0)) throw new Error(`--timeout must be a positive number of seconds (got ${v})`);
      else o.timeout = Number(v);
    } else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

/** Run one command. Returns the command's result; throws on failure. */
export async function runCommand(cmd, argv, { log, env = process.env, signal, ...io } = {}) {
  if (!COMMANDS.includes(cmd)) throw new Error(`unknown command ${cmd ?? ''} (use ${COMMANDS.join(', ')})`);
  const o = parseArgs(argv);
  if (cmd === 'init') return init({ dir: process.cwd(), log });
  const config = loadConfig(o.config);
  if (cmd === 'render') return render({ config, log });
  if (cmd === 'up' || cmd === 'down') return compose({ config, action: cmd, dryRun: o.dryRun, log, env, ...io });
  if (cmd === 'ship') return ship({ config, log, once: o.once, signal, ...io });
  return smoke({ config, log, timeoutSeconds: o.timeout, ...io });
}

/** Process entry: builds the logger from the SHIPSEAT_* environment and sets the exit code. */
export async function main(cmd, argv) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'observability-stack', runId: process.env.SHIPSEAT_RUN_ID, file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'observability-stack.jsonl') });
  const ac = new AbortController();
  process.once('SIGINT', () => ac.abort());
  process.once('SIGTERM', () => ac.abort());
  try { await runCommand(cmd, argv, { log, signal: ac.signal }); } catch (err) {
    log.error('cli.fail', `${cmd ?? 'command'}: ${err.message}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv[2], process.argv.slice(3));
