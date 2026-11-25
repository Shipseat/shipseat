// Monitor registry: validate, list, probe. Registry shape: { "monitors": [ {...} ] }.
import { readFileSync, existsSync } from 'node:fs';

const KINDS = ['http', 'heartbeat'];
const KEYS = ['id', 'kind', 'url', 'expectStatus', 'intervalSeconds', 'timeoutMs', 'owner', 'runbook'];
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ROLE = /^[A-Za-z][A-Za-z0-9 _./-]{0,63}$/;
const SECRET_PARAM = /(token|secret|passw|api[-_]?key|apikey|signature|^sig$|credential|auth)/i;

/** Read and parse a JSON file; the error names the file. */
export function readJson(file, what) {
  if (!existsSync(file)) throw new Error(`${what} not found: ${file}`);
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`cannot parse ${what} ${file}: ${err.message}`); }
}

function urlErrors(raw, where) {
  let u;
  try { u = new URL(raw); } catch { return [`${where}: url is not a valid URL`]; }
  const errors = [];
  if (!['http:', 'https:'].includes(u.protocol)) errors.push(`${where}: url must be http or https`);
  if (u.username || u.password) errors.push(`${where}: url must not contain credentials`);
  for (const k of u.searchParams.keys()) if (SECRET_PARAM.test(k)) errors.push(`${where}: url query parameter "${k}" looks like a credential`);
  return errors;
}

/**
 * Validate a registry document. Returns error strings; empty means valid.
 * @param {unknown} doc
 * @param {object} cfg the `monitors` section of the config
 */
export function validateMonitors(doc, cfg) {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.monitors)) return ['registry must be an object with a "monitors" array'];
  const errors = Object.keys(doc).filter((k) => k !== 'monitors').map((k) => `unknown registry key ${k}`);
  const seen = new Set();
  doc.monitors.forEach((m, i) => {
    const where = `monitors[${i}]${m?.id ? ` (${m.id})` : ''}`;
    if (m === null || typeof m !== 'object' || Array.isArray(m)) { errors.push(`${where}: must be an object`); return; }
    for (const k of Object.keys(m)) if (!KEYS.includes(k)) errors.push(`${where}: unknown key ${k}`);
    if (typeof m.id !== 'string' || !ID.test(m.id)) errors.push(`${where}: id must match ${ID}`);
    else if (seen.has(m.id)) errors.push(`${where}: duplicate id ${m.id}`);
    else seen.add(m.id);
    if (!KINDS.includes(m.kind)) errors.push(`${where}: kind must be one of ${KINDS.join(', ')}`);
    if (m.kind === 'http') {
      if (typeof m.url !== 'string') errors.push(`${where}: http monitor needs a url`);
      else errors.push(...urlErrors(m.url, where));
      if (!Number.isInteger(m.timeoutMs) || m.timeoutMs < cfg.timeoutMinMs || m.timeoutMs > cfg.timeoutMaxMs) errors.push(`${where}: timeoutMs must be an integer from ${cfg.timeoutMinMs} to ${cfg.timeoutMaxMs}`);
    } else if (m.kind === 'heartbeat') {
      if (m.url !== undefined) errors.push(`${where}: heartbeat monitor must not have a url`);
      if (m.expectStatus !== undefined) errors.push(`${where}: heartbeat monitor must not have expectStatus`);
    }
    if (m.expectStatus !== undefined && (!Number.isInteger(m.expectStatus) || m.expectStatus < 100 || m.expectStatus > 599)) errors.push(`${where}: expectStatus must be an integer from 100 to 599`);
    if (!Number.isInteger(m.intervalSeconds) || m.intervalSeconds < cfg.intervalMinSeconds || m.intervalSeconds > cfg.intervalMaxSeconds) errors.push(`${where}: intervalSeconds must be an integer from ${cfg.intervalMinSeconds} to ${cfg.intervalMaxSeconds}`);
    if (typeof m.owner !== 'string' || !ROLE.test(m.owner) || m.owner.includes('@')) errors.push(`${where}: owner must be a role name (letters, digits, spaces, . _ / -), not a person's address`);
    if (typeof m.runbook !== 'string' || !m.runbook.trim()) errors.push(`${where}: runbook (url or path) is required`);
    else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(m.runbook)) errors.push(...urlErrors(m.runbook, `${where} runbook`));
  });
  return errors;
}

async function probeHttp(m, cfg, fetchFn) {
  const expect = m.expectStatus ?? 200;
  const signal = AbortSignal.timeout(m.timeoutMs);
  let url = new URL(m.url);
  const host = url.host;
  try {
    for (let hop = 0; hop <= cfg.maxRedirects; hop++) {
      const res = await fetchFn(url, { redirect: 'manual', signal });
      await res.body?.cancel();
      if (res.status === expect) return { ok: true, status: res.status };
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        const next = new URL(location, url);
        if (next.host !== host) return { ok: false, status: res.status, reason: `redirect to another host refused (${next.host})` };
        if (next.protocol !== url.protocol) return { ok: false, status: res.status, reason: `redirect changes protocol refused (${next.protocol})` };
        url = next;
        continue;
      }
      return { ok: false, status: res.status, reason: `status ${res.status}, expected ${expect}` };
    }
    return { ok: false, reason: `more than ${cfg.maxRedirects} redirects` };
  } catch (err) {
    if (err?.name === 'TimeoutError' || signal.aborted) return { ok: false, reason: `timeout after ${m.timeoutMs} ms` };
    return { ok: false, reason: `request failed: ${err?.cause?.code ?? err?.message ?? err}` };
  }
}

function probeHeartbeat(m, cfg, heartbeats, now) {
  const seen = heartbeats[m.id];
  if (seen === undefined) return { ok: false, reason: 'heartbeat never seen' };
  const t = Date.parse(seen);
  if (Number.isNaN(t)) return { ok: false, reason: `heartbeat timestamp is not valid (${seen})` };
  const ageS = Math.round((now - t) / 1000);
  const limit = m.intervalSeconds + cfg.heartbeatGraceSeconds;
  return ageS > limit ? { ok: false, reason: `last heartbeat ${ageS} s ago, limit ${limit} s` } : { ok: true };
}

/**
 * Probe every monitor once. Logs probe.ok or probe.fail per monitor (by id, never by URL).
 * @param {{monitors:object[], cfg:object, heartbeats?:object, fetchFn?:Function, now?:number, log:object}} ctx
 * @returns {Promise<{id:string, ok:boolean, reason?:string, status?:number}[]>}
 */
export async function probeAll({ monitors, cfg, heartbeats = {}, fetchFn = fetch, now = Date.now(), log }) {
  return Promise.all(monitors.map(async (m) => {
    const t0 = Date.now();
    const r = m.kind === 'http' ? await probeHttp(m, cfg, fetchFn) : probeHeartbeat(m, cfg, heartbeats, now);
    const extra = { monitor: m.id, kind: m.kind, owner: m.owner, runbook: m.runbook, durationMs: Date.now() - t0, ...(r.status ? { httpStatus: r.status } : {}) };
    if (r.ok) log.info('probe.ok', `${m.id} ok`, extra);
    else log.error('probe.fail', `${m.id}: ${r.reason}`, extra);
    return { id: m.id, ...r };
  }));
}
