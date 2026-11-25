// Run a fixed executable with an argument array: no shell, allowlisted environment, hard timeout.
import { spawn, spawnSync } from 'node:child_process';

// Same small base environment the Shipseat CLI gives plugins. Anything else must be named in config.
const SAFE_ENV = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TZ'];
const MAX_CAPTURE = 65536;

/**
 * Base variables plus the named ones, copied from source; `extra` is added as is.
 * @param {string[]} [names]
 * @param {object} [source]
 * @param {object} [extra]
 */
export function buildEnv(names = [], source = process.env, extra = {}) {
  const out = {};
  for (const n of [...SAFE_ENV, ...names]) if (source[n] !== undefined) out[n] = source[n];
  return { ...out, ...extra };
}

/** Last non-empty line of a text, or an empty string. */
export function lastLine(text) {
  // A runtime trailer such as "Node.js v22.1.0" hides the real error, so it is skipped.
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.filter((l) => !/^Node\.js v\d/.test(l)).at(-1) ?? lines.at(-1) ?? '';
}

function killTree(child) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-child.pid, 'SIGKILL');
  } catch { /* already gone */ }
  child.kill('SIGKILL');
}

/**
 * @param {{command: string, args: string[], cwd: string, env: object, timeoutMs: number}} spec
 * @returns {Promise<{code: number|null, timedOut: boolean, error?: string, stdout: string, stderr: string}>}
 */
export function runCommand({ command, args, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let done = false;
    let timer;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: null, ...r, timedOut, stdout, stderr });
    };
    let child;
    try {
      child = spawn(command, args, { cwd, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    } catch (err) { finish({ error: err.message }); return; }
    child.stdout.on('data', (d) => { stdout = (stdout + d).slice(-MAX_CAPTURE); });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-MAX_CAPTURE); });
    child.on('error', (err) => finish({ error: err.message }));
    child.on('close', (code) => finish({ code }));
    timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
  });
}
