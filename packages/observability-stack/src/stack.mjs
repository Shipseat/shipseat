// `up` / `down`: render, then drive `docker compose` with a fixed argument array (never a shell).
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { REQUIRED_ENV } from './config.mjs';
import { render } from './render.mjs';

/** Find an executable on PATH. Returns the full path or null. */
export function findExecutable(name, env = process.env) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const file = join(dir, name + ext);
      if (existsSync(file)) return file;
    }
  }
  return null;
}

/** Parse KEY=VALUE lines of a .env file (comments and blanks skipped). */
export function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (m && !raw.trimStart().startsWith('#')) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

const isPlaceholder = (v) => /^<.*>$/.test(v);

/** Names of required variables that are unset, empty or still a <placeholder>, in the process env or the .env file. */
export function missingEnv({ env, envFile }) {
  const fromFile = envFile && existsSync(envFile) ? parseEnvFile(readFileSync(envFile, 'utf8')) : {};
  return REQUIRED_ENV.filter((n) => {
    const v = (env[n] ?? fromFile[n] ?? '').trim();
    return !v || isPlaceholder(v);
  });
}

/** The exact docker argument list for a compose action. */
export function composeArgs(c, action) {
  const envFile = join(c.dir, '.env');
  return ['compose', '-f', join(c.outDir, 'docker-compose.yml'), ...(existsSync(envFile) ? ['--env-file', envFile] : []), ...(action === 'up' ? ['up', '-d', '--wait'] : ['down'])];
}

function runDocker(exe, args, { spawn, env, log }) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    const pump = (stream, level) => {
      let buf = '';
      stream?.on('data', (d) => {
        buf += d;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const l of lines) if (l.trim()) log[level]('docker.output', l);
      });
      stream?.on('end', () => { if (buf.trim()) log[level]('docker.output', buf); });
    };
    pump(child.stdout, 'info');
    pump(child.stderr, 'info');
    child.on('error', (err) => reject(new Error(`cannot start docker (${exe}): ${err.message}`)));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`docker ${args.slice(0, 1).join(' ')} exited with code ${code}`))));
  });
}

/**
 * action: 'up' or 'down'. dryRun logs the exact argument list and does nothing else.
 * Refuses (throws) when docker is missing, or for `up` when required env variables are missing.
 */
export function compose({ config: c, action, dryRun = false, log, env = process.env, spawn = nodeSpawn, which = findExecutable }) {
  return log.action(action, async () => {
    const args = composeArgs(c, action);
    if (dryRun) {
      log.info(`${action}.plan`, `dry run: would run docker with these arguments, nothing executed`, { exe: 'docker', args });
      return { dryRun: true, args };
    }
    const exe = which('docker', env);
    if (!exe) throw new Error('docker not found on PATH: install Docker (with the compose plugin) and try again');
    if (action === 'up') {
      const missing = missingEnv({ env, envFile: join(c.dir, '.env') });
      if (missing.length) throw new Error(`missing required environment variables: ${missing.join(', ')} (see .env.example; values are never printed)`);
    }
    await render({ config: c, log });
    await runDocker(exe, composeArgs(c, action), { spawn, env, log });
    return { dryRun: false, args };
  });
}
