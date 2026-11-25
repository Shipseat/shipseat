// shipseat CLI: list | doctor | run | status. All output goes through the shared logger.
import { spawn } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import { createLogger } from '@shipseat/log';
import { loadConfig, discoverPlugins, readStatus } from './runtime.mjs';
import { PORTS, SUPPORTED_PROTOCOLS, resolveProviders } from './contract.mjs';

// Plugins get a small, fixed environment plus the variables they ask for. Ambient tokens and cloud
// credentials never reach a plugin unless its manifest or the org config names them.
const SAFE_ENV = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TZ', 'NODE_OPTIONS'];
const PASS_PREFIX = 'SHIPSEAT_PASS_';

/**
 * The environment for one plugin run: SAFE_ENV, the names in the manifest `env` and in the org
 * config `env[plugin]` (copied when the caller has them set), and `SHIPSEAT_PASS_<NAME>` as `<NAME>`.
 * SHIPSEAT_ENV lists every name a plugin was allowed to receive, set or not, so a plugin can refuse
 * to run when a variable it depends on (a kill switch) could not have reached it.
 */
export function pluginEnv(env, manifest, config) {
  const allowed = new Set([...(manifest.env ?? []), ...(config.env?.[manifest.name] ?? [])]);
  const out = {};
  for (const k of [...SAFE_ENV, ...allowed]) if (env[k] !== undefined) out[k] = env[k];
  for (const [k, v] of Object.entries(env)) if (k.startsWith(PASS_PREFIX) && k.length > PASS_PREFIX.length) { out[k.slice(PASS_PREFIX.length)] = v; allowed.add(k.slice(PASS_PREFIX.length)); }
  out.SHIPSEAT_ENV = [...allowed].sort().join(',');
  return out;
}

/** Resolve a command entry to a real file that is inside the plugin directory (follows symlinks). */
export function resolveEntry(pluginDir, entry) {
  const root = realpathSync(pluginDir);
  const file = realpathSync(join(root, entry));
  const rel = relative(root, file);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('entry resolves outside the plugin directory');
  if (!statSync(file).isFile()) throw new Error('entry is not a regular file');
  return file;
}

function parse(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pretty') flags.pretty = true;
    else if (a === '--config') flags.config = argv[++i];
    else if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
    else rest.push(a);
  }
  return { flags, cmd: rest[0], args: rest.slice(1) };
}

export async function main(argv, { stream = process.stdout, env = process.env, cwd = process.cwd() } = {}) {
  const { flags, cmd, args } = parse(argv);
  const fmt = flags.pretty ? 'pretty' : 'json';
  const bootLog = createLogger({ repo: 'shipseat', component: 'cli', stream, format: fmt });

  if (!['list', 'doctor', 'run', 'status'].includes(cmd)) {
    bootLog.error('cli.usage', 'usage: shipseat [--config file] [--pretty] list | doctor | run <plugin> <command> [-- args] | status');
    return 2;
  }

  let config;
  try { config = loadConfig(flags.config, cwd); } catch (err) {
    bootLog.error('config.invalid', err.message);
    return 1;
  }
  const log = createLogger({
    repo: config.repo, component: 'cli', stream, format: fmt,
    file: join(config.logDir, 'shipseat-cli.jsonl'),
  });

  if (cmd === 'list') {
    for (const p of discoverPlugins(config)) {
      const m = p.manifest;
      log.info('plugin.found', m ? `${m.name}@${m.version}` : p.dir, { role: m?.role, valid: p.errors.length === 0, commands: m ? Object.keys(m.commands ?? {}) : [] });
    }
    return 0;
  }

  if (cmd === 'doctor') {
    let bad = 0;
    const major = Number(process.versions.node.split('.')[0]);
    if (major < 22) { log.error('doctor.node', `node ${process.versions.node}, need >=22`); bad++; } else log.info('doctor.node', `node ${process.versions.node}`);
    const plugins = discoverPlugins(config);
    if (!plugins.length) { log.warn('doctor.plugins', 'no plugins found'); }
    for (const p of plugins) {
      const id = p.manifest?.name ?? p.dir;
      if (p.errors.length) { log.error('doctor.plugin', `${id}: ${p.errors.join('; ')}`, { plugin: id }); bad++; continue; }
      if (p.manifest.platforms && !p.manifest.platforms.includes(process.platform)) log.warn('doctor.platform', `${id} does not list ${process.platform}`, { plugin: id });
      log.info('doctor.plugin', `${id} ok`, { plugin: id });
    }
    for (const msg of resolveProviders(config, plugins.filter((p) => !p.errors.length))) { log.error('doctor.provider', msg); bad++; }
    for (const p of plugins) for (const r of p.manifest?.requires ?? []) {
      if (!config.providers?.[r.port]) { log.warn('doctor.requires', `${p.manifest.name} needs ${r.port}, none selected`, { plugin: p.manifest.name, port: r.port }); }
    }
    log.info('doctor.summary', bad ? `${bad} problem(s)` : 'all good', { problems: bad, protocols: SUPPORTED_PROTOCOLS, ports: PORTS });
    return bad ? 1 : 0;
  }

  if (cmd === 'status') {
    const rows = readStatus(config.logDir);
    if (!rows.length) log.warn('status.empty', `no log lines in ${config.logDir}`);
    for (const r of rows) {
      log.info('status.row', r.key, { lastEvent: r.lastEvent, lastTs: r.lastTs, runs: r.runs, lastFail: r.lastFail });
    }
    return rows.some((r) => r.lastFail && r.lastFail.ts >= r.lastTs) ? 1 : 0;
  }

  // run
  const [pluginName, cmdName, ...extra] = args;
  const plugin = discoverPlugins(config).find((p) => p.manifest?.name === pluginName);
  if (!plugin || plugin.errors.length) { log.error('run.plugin', `plugin ${pluginName} not found or invalid`); return 1; }
  const command = plugin.manifest.commands[cmdName];
  if (!command) { log.error('run.command', `${pluginName} has no command ${cmdName}`); return 1; }

  const runLog = createLogger({ repo: config.repo, component: `run:${pluginName}.${cmdName}`, stream, format: fmt, file: join(config.logDir, 'shipseat-cli.jsonl') });
  try {
    await runLog.action('run', () => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [resolveEntry(plugin.dir, command.entry), ...extra], {
        // The caller's folder, so relative paths in plugin arguments and plugin config lookups mean what the caller typed.
        cwd, stdio: ['ignore', 'inherit', 'inherit'],
        env: { ...pluginEnv(env, plugin.manifest, config), SHIPSEAT_RUN_ID: runLog.runId, SHIPSEAT_CONFIG: config.file, SHIPSEAT_REPO: config.repo, SHIPSEAT_LOG_DIR: config.logDir },
      });
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`exit code ${code}`))));
    }), { plugin: pluginName, command: cmdName });
    return 0;
  } catch {
    return 1;
  }
}
