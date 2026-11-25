// Hook runner and the three hook handlers (Claude Code hook protocol).
// stdin: one JSON object. Exit 0 = allow, exit 2 = block with the reason on stderr (as a log line).
// Anything malformed fails open: exit 0 and a warning.
import { spawnSync } from 'node:child_process';
import { createLogger } from '@shipseat/log';
import { loadConfig } from './config.mjs';
import { splitCommands } from './tokenize.mjs';
import { evaluateGitCommand, findGitCalls, analyzePush, programIndex } from './git-rules.mjs';
import { failureCount, recordOutcome, stateFile } from './state.mjs';

const MAX_STDIN = 5_000_000;

async function readAll(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_STDIN) throw new Error(`stdin larger than ${MAX_STDIN} bytes`);
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Checked-out branch of the repository at cwd, or undefined (not a repository, detached HEAD, no git). */
export function currentBranch(cwd) {
  const r = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, encoding: 'utf8', timeout: 5000 });
  const name = r.status === 0 ? r.stdout.trim() : '';
  return name && name !== 'HEAD' ? name : undefined;
}

/**
 * Run one hook: read stdin, call handler, translate its verdict to an exit code.
 * @param {string} name hook name, used as the log component
 * @param {(ctx: {payload: object, config: object, root: string, log: object}) => ({block: {rule: string, reason: string}}|undefined|Promise<any>)} handler
 * @returns {Promise<number>} exit code: 0 allow, 2 block
 */
export async function runHook(name, handler, { stdin = process.stdin, stderr = process.stderr, env = process.env, cwd = process.cwd() } = {}) {
  const log = createLogger({ repo: env.SHIPSEAT_REPO || 'shipseat', component: name, stream: stderr });
  let payload;
  try {
    payload = JSON.parse(await readAll(stdin));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('not a JSON object');
  } catch (err) {
    log.warn('hook.input.invalid', `${name}: stdin is not a JSON object (${err.message}); allowing`);
    return 0;
  }
  const root = env.CLAUDE_PROJECT_DIR || (typeof payload.cwd === 'string' && payload.cwd) || cwd;
  let config;
  try { config = loadConfig(root); } catch (err) {
    log.warn('hook.config.invalid', `${name}: ${err.message}; allowing`);
    return 0;
  }
  try {
    const verdict = await handler({ payload, config, root, log });
    if (verdict?.block) {
      log.error(`${name}.block`, verdict.block.reason, { rule: verdict.block.rule });
      return 2;
    }
  } catch (err) {
    log.warn('hook.error', `${name}: ${err.message}; allowing`);
  }
  return 0;
}

const bashCommand = (payload) => (payload.tool_name === 'Bash' && typeof payload.tool_input?.command === 'string' ? payload.tool_input.command : null);
const mentions = (command, word) => new RegExp(`\\b${word}\\b`).test(command);

/** PreToolUse handler: block dangerous git commands. */
export function guardGit({ payload, config, root }) {
  const command = bashCommand(payload);
  if (command === null) return undefined;
  const branch = mentions(command, 'push') || mentions(command, 'rebase') ? currentBranch(root) : undefined;
  const v = evaluateGitCommand(command, config, { currentBranch: branch });
  return v.allow ? undefined : { block: { rule: v.rule, reason: v.reason } };
}

/** True when a Bash tool_response reports a failure. */
export function isFailure(response, payload = {}) {
  if (payload.is_error === true) return true;
  if (!response || typeof response !== 'object') return false;
  const code = [response.exit_code, response.exitCode, response.code].find((c) => typeof c === 'number');
  return (code !== undefined && code !== 0) || response.is_error === true || response.isError === true;
}

/** PostToolUse handler: record the outcome of test/build commands. */
export function recordResult({ payload, config, root, log }) {
  const command = bashCommand(payload);
  if (command === null) return undefined;
  const patterns = config.testCommandPatterns.map((p) => new RegExp(p));
  const isTest = (words) => { const text = words.slice(programIndex(words)).join(' '); return patterns.some((re) => re.test(text)); };
  if (!splitCommands(command).some(isTest)) return undefined;
  const passed = !isFailure(payload.tool_response, payload);
  const result = recordOutcome(stateFile(root, config), payload.session_id || 'default', { passed, command });
  if (result.replaced) log.warn('state.reset', `${result.replaced}; started a fresh state file`);
  log.info('record-result.recorded', passed ? 'test/build passed; failure count reset' : 'test/build failed', { passed, consecutiveFailures: result.consecutiveFailures });
  return undefined;
}

/** PreToolUse handler: block `git push` after too many consecutive test/build failures. */
export function guardPush({ payload, config, root, log }) {
  const command = bashCommand(payload);
  if (command === null || !mentions(command, 'push')) return undefined;
  const pushes = findGitCalls(command).filter((c) => c.sub === 'push');
  if (!pushes.length) return undefined;
  const file = stateFile(root, config);
  let count;
  try { count = failureCount(file, payload.session_id || 'default'); } catch (err) {
    log.warn('state.unreadable', `${err.message}; allowing`);
    return undefined;
  }
  if (count < config.maxFailuresBeforePushBlock) return undefined;
  const branch = currentBranch(root);
  const exempt = new Set(config.pushExemptBranches);
  const allExempt = pushes.every((c) => analyzePush(c.args, branch).targets.every((t) => t !== null && exempt.has(t)));
  if (allExempt) return undefined;
  return {
    block: {
      rule: 'push-after-failures',
      reason: `Push blocked: ${count} consecutive test/build failures in this session (limit ${config.maxFailuresBeforePushBlock}). Fix the failing tests and run them again; one passing run resets the count. State: ${file}`,
    },
  };
}
