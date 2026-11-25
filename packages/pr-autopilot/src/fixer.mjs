// Runs the injected fixer: a configured executable with fixed arguments, a timeout and an allowlisted environment.
import { spawn } from 'node:child_process';

const MAX_OUTPUT = 4000;

/**
 * Environment for the fixer: only the allowlisted names present in `env`, plus three context variables.
 * @param {string[]} allow variable names to pass through
 * @param {object} env source environment
 * @param {{change: string, sha: string, reason: string}} context
 */
export function buildFixerEnv(allow, env, context) {
  const out = {};
  for (const name of allow) if (env[name] !== undefined) out[name] = env[name];
  return { ...out, PR_AUTOPILOT_CHANGE: context.change, PR_AUTOPILOT_SHA: context.sha, PR_AUTOPILOT_REASON: context.reason };
}

/**
 * Run the fixer once. Never throws and never uses a shell. Resolves with ok false on a non-zero exit,
 * a timeout or a start failure.
 * @param {{fixer: object, env?: object, context: object}} args
 * @returns {Promise<{ok: boolean, exitCode: number|null, timedOut: boolean, output: string, error?: string}>}
 */
export function runFixerCommand({ fixer, env = process.env, context }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(fixer.command, fixer.args, { env: buildFixerEnv(fixer.env, env, context), shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      resolve({ ok: false, exitCode: null, timedOut: false, output: '', error: `cannot start fixer ${fixer.command}: ${err.message}` });
      return;
    }
    let output = '';
    const keep = (d) => { output = (output + d).slice(-MAX_OUTPUT); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, fixer.timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, exitCode: null, timedOut: false, output, error: `cannot start fixer ${fixer.command}: ${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const error = timedOut ? `fixer ${fixer.command} timed out after ${fixer.timeoutMs} ms` : code !== 0 ? `fixer ${fixer.command} exited with ${code}` : undefined;
      resolve({ ok: !error, exitCode: code, timedOut, output, error });
    });
  });
}
