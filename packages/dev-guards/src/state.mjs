// Per-session test/build outcome state: <stateDir>/state.json.
// Stores counts, a truncated command (never output) and timestamps. Not safe against two
// processes writing at the same moment; the worst case is one lost update.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { redact } from '@shipseat/log';

const MAX_COMMAND = 200;
const MAX_SESSIONS = 100;

/** Path of the state file for a project root. */
export const stateFile = (root, config) => join(root, config.stateDir, 'state.json');

/** Read the state. A missing file is an empty state; an unreadable one throws an error naming the file. */
export function readState(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return { sessions: {} };
    throw new Error(`state file ${file}: cannot read (${err.message})`);
  }
  try {
    const state = JSON.parse(text);
    if (!state || typeof state.sessions !== 'object' || Array.isArray(state.sessions) || state.sessions === null) throw new Error('missing sessions object');
    return state;
  } catch (err) {
    throw new Error(`state file ${file}: not valid state (${err.message})`);
  }
}

/** Consecutive failures recorded for a session (0 when unknown). */
export const failureCount = (file, sessionId) => readState(file).sessions[sessionId]?.consecutiveFailures ?? 0;

/**
 * Record a test/build outcome for a session. A pass resets the count; a failure adds one.
 * An unreadable state file is replaced; `replaced` in the result tells the caller to warn.
 * @returns {{consecutiveFailures: number, replaced: string|null}}
 */
export function recordOutcome(file, sessionId, { passed, command, now = new Date() }) {
  let state;
  let replaced = null;
  try { state = readState(file); } catch (err) { state = { sessions: {} }; replaced = err.message; }
  const at = now.toISOString();
  const prev = state.sessions[sessionId];
  const entry = {
    consecutiveFailures: passed ? 0 : (prev?.consecutiveFailures ?? 0) + 1,
    lastResult: passed ? 'pass' : 'fail',
    lastCommand: String(redact(command)).slice(0, MAX_COMMAND),
    firstSeenAt: prev?.firstSeenAt ?? at,
    lastAt: at,
  };
  state.sessions[sessionId] = entry;
  const ids = Object.keys(state.sessions).sort((a, b) => state.sessions[b].lastAt.localeCompare(state.sessions[a].lastAt));
  for (const id of ids.slice(MAX_SESSIONS)) delete state.sessions[id];
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, file);
  return { consecutiveFailures: entry.consecutiveFailures, replaced };
}
