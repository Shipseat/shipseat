// Gates that need no provider: time window, lock file, kill switch.
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const toMinutes = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };

/** True when `now` (UTC) is inside [start, end). The window may wrap midnight. Empty start and end = always. */
export function inWindow(now, start, end) {
  if (!start && !end) return true;
  const m = now.getUTCHours() * 60 + now.getUTCMinutes();
  const s = toMinutes(start);
  const e = toMinutes(end);
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/** True when the kill switch file exists. */
export const stopRequested = (stopFile) => existsSync(stopFile);

/**
 * Inspect the lock without changing it. Age comes from the file's modification time.
 * @returns {{held: boolean, stale: boolean, ageSeconds?: number, info?: object}}
 */
export function lockState(file, staleSeconds, now = new Date()) {
  let st;
  try { st = statSync(file); } catch { return { held: false, stale: false }; }
  const ageSeconds = Math.max(0, Math.floor((now.getTime() - st.mtimeMs) / 1000));
  let info;
  try { info = JSON.parse(readFileSync(file, 'utf8')); } catch { info = undefined; }
  return { held: true, stale: ageSeconds > staleSeconds, ageSeconds, info };
}

/**
 * Take the exclusive lock (create-if-absent). A lock older than staleSeconds is replaced.
 * @returns {{ok: boolean, tookOver?: boolean, state?: object}}
 */
export function acquireLock(file, { staleSeconds, runId, now = new Date() }) {
  mkdirSync(dirname(file), { recursive: true });
  const write = () => writeFileSync(file, JSON.stringify({ runId, startedAt: now.toISOString(), pid: process.pid }), { flag: 'wx' });
  try { write(); return { ok: true, tookOver: false }; } catch (err) { if (err.code !== 'EEXIST') throw err; }
  const state = lockState(file, staleSeconds, now);
  if (state.held && !state.stale) return { ok: false, state };
  try { unlinkSync(file); write(); } catch (err) {
    if (err.code === 'EEXIST' || err.code === 'ENOENT') return { ok: false, state: lockState(file, staleSeconds, now) };
    throw err;
  }
  return { ok: true, tookOver: true };
}

/** Remove the lock only if this run owns it. */
export function releaseLock(file, runId) {
  try {
    if (JSON.parse(readFileSync(file, 'utf8')).runId === runId) unlinkSync(file);
  } catch { /* lock already gone or replaced */ }
}
