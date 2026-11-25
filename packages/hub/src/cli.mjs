// shipseat CLI: list | doctor | run | status. All output goes through the shared logger.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { loadConfig, discoverPlugins, readStatus } from './runtime.mjs';
import { PORTS, SUPPORTED_PROTOCOLS } from './contract.mjs';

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

export async function main(argv, { stream = process.stdout, env = process.env } = {}) {
  const { flags, cmd, args } = parse(argv);
  const fmt = flags.pretty ? 'pretty' : 'json';
  const bootLog = createLogger({ repo: 'shipseat', component: 'cli', stream, format: fmt });

  if (!['list', 'doctor', 'run', 'status'].includes(cmd)) {
    bootLog.error('cli.usage', 'usage: shipseat [--config file] [--pretty] list | doctor | run <plugin> <command> [-- args] | status');
    return 2;
  }

  let config;
  try { config = loadConfig(flags.config); } catch (err) {
    bootLog.error('config.invalid', err.message);
    return 1;
  }
  const log = createLogger({
    repo: config.repo, component: 'cli', stream, format: fmt,
    file: join(config.logDir, `${config.repo}-cli.jsonl`),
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
    const provided = new Set();
    for (const p of plugins) {
      const id = p.manifest?.name ?? p.dir;
      if (p.errors.length) { log.error('doctor.plugin', `${id}: ${p.errors.join('; ')}`, { plugin: id }); bad++; continue; }
      if (p.manifest.platforms && !p.manifest.platforms.includes(process.platform)) log.warn('doctor.platform', `${id} does not list ${process.platform}`, { plugin: id });
      for (const pr of p.manifest.provides ?? []) provided.add(`${pr.port}:${p.manifest.name}:${pr.name}`);
      log.info('doctor.plugin', `${id} ok`, { plugin: id });
    }
    for (const [port, sel] of Object.entries(config.providers ?? {})) {
      if (!provided.has(`${port}:${sel.plugin}:${sel.name}`)) { log.error('doctor.provider', `${port}: no plugin ${sel.plugin} provides ${sel.name}`, { port }); bad++; }
    }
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

  const runLog = createLogger({ repo: config.repo, component: `run:${pluginName}.${cmdName}`, stream, format: fmt, file: join(config.logDir, `${config.repo}-cli.jsonl`) });
  try {
    await runLog.action('run', () => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(plugin.dir, command.entry), ...extra], {
        cwd: plugin.dir, stdio: ['ignore', 'inherit', 'inherit'],
        env: { ...env, SHIPSEAT_RUN_ID: runLog.runId, SHIPSEAT_CONFIG: config.file, SHIPSEAT_REPO: config.repo, SHIPSEAT_LOG_DIR: config.logDir },
      });
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`exit code ${code}`))));
    }), { plugin: pluginName, command: cmdName });
    return 0;
  } catch {
    return 1;
  }
}
