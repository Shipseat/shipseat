// Shipseat log contract, protocol 1.
// One JSON line per event: protocol, ts (UTC ISO), level, repo, component, runId, event, message.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const LOG_PROTOCOL = 1;
export const SUPPORTED_LOG_PROTOCOLS = [1];
export const LEVELS = ['debug', 'info', 'warn', 'error'];
export const REQUIRED_FIELDS = ['ts', 'level', 'repo', 'component', 'runId', 'event', 'message'];

const SECRET_KEY = /(pass(word)?|secret|token|api[-_]?key|authorization|cookie|private[-_]?key|credential)/i;
const VALUE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];
// Patterns that keep a prefix (and suffix) and replace only the secret part.
const KEEP_PREFIX = [
  /([?&](?:access_token|token|api_key|apikey|key|secret|signature|sig|password)=)[^&\s"']+/gi, // ?access_token=...
  /(\/\/[^/\s:@]+:)[^@\s/]+(@)/g, // user:password@host
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const MAX_DEPTH = 8;
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL = new RegExp('[' + [[0, 31], [127, 159], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069]].map(([a, b]) => String.fromCharCode(a) + '-' + String.fromCharCode(b)).join('') + ']', 'g');
const IDENT = /^[A-Za-z0-9._:@-]{1,64}$/;

/** Redact secrets and personal identifiers from any value. Cycle-safe and depth-limited. */
export function redact(value, key = '', seen = new WeakSet(), depth = 0) {
  if (typeof value === 'string') {
    if (SECRET_KEY.test(key)) return '[redacted]';
    let out = value.replace(EMAIL, '[email]');
    for (const p of VALUE_PATTERNS) out = out.replace(p, '[redacted]');
    for (const p of KEEP_PREFIX) out = out.replace(p, '$1[redacted]$2');
    return out;
  }
  if (value && typeof value === 'object') {
    if (seen.has(value) || depth >= MAX_DEPTH) return '[unserializable]';
    seen.add(value);
    if (Array.isArray(value)) return value.map((v) => redact(v, key, seen, depth + 1));
    const out = {};
    for (const k of Object.keys(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, k);
      out[k] = desc && 'value' in desc ? redact(desc.value, k, seen, depth + 1) : '[getter]';
    }
    return out;
  }
  if (typeof value === 'bigint') return String(value);
  return SECRET_KEY.test(key) && value != null ? '[redacted]' : value;
}

export function validateLine(line) {
  const errors = [];
  if (!SUPPORTED_LOG_PROTOCOLS.includes(line?.protocol)) errors.push(`protocol must be one of ${SUPPORTED_LOG_PROTOCOLS.join(',')}`);
  for (const f of REQUIRED_FIELDS) if (typeof line?.[f] !== 'string' || !line[f]) errors.push(`missing ${f}`);
  if (typeof line?.ts === 'string') {
    const ok = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(line.ts) && new Date(line.ts).toISOString() === line.ts;
    if (!ok) errors.push('ts must be canonical UTC ISO (toISOString)');
  }
  if (line?.level && !LEVELS.includes(line.level)) errors.push(`bad level ${line.level}`);
  return errors;
}

const clean = (s) => String(s).replace(CONTROL, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

export function prettyFormat(l) {
  const { protocol, ts, level, repo, component, runId, event, message, ...rest } = l;
  const extra = Object.keys(rest).length ? ' ' + JSON.stringify(rest) : '';
  return clean(`${ts.slice(11, 19)} ${level.toUpperCase().padEnd(5)} ${repo}/${component} ${event} ${message}${extra}`);
}

/**
 * createLogger({ repo, component, runId?, file?, stream?, format? })
 * repo/component: 1-64 chars of letters, digits and . _ : @ - (no path separators, no control chars).
 * stream: object with write(string), default process.stdout; null disables screen output.
 * format: 'json' (default) or 'pretty' for the screen only; files are always JSON.
 * Caller-supplied extra fields cannot replace contract fields; doing so throws.
 */
export function createLogger({ repo, component, runId = randomUUID(), file, stream = process.stdout, format = 'json', now = () => new Date() }) {
  if (!IDENT.test(repo ?? '') || !IDENT.test(component ?? '')) throw new Error('logger needs repo and component (1-64 chars: letters, digits, . _ : @ -)');
  if (file) mkdirSync(dirname(file), { recursive: true });
  const reserved = new Set([...REQUIRED_FIELDS, 'protocol']);

  const emit = (level, event, message, extra = {}) => {
    for (const k of Object.keys(extra)) if (reserved.has(k)) throw new Error(`reserved log field: ${k}`);
    const line = { ...redact(extra), protocol: LOG_PROTOCOL, ts: now().toISOString(), level, repo, component, runId, event: String(event), message: redact(String(message)) };
    const errs = validateLine(line);
    if (errs.length) throw new Error(`invalid log line: ${errs.join(', ')}`);
    const json = JSON.stringify(line);
    if (stream) stream.write((format === 'pretty' ? prettyFormat(line) : json) + '\n');
    if (file) appendFileSync(file, json + '\n');
    return line;
  };

  return {
    runId,
    debug: (e, m, x) => emit('debug', e, m, x),
    info: (e, m, x) => emit('info', e, m, x),
    warn: (e, m, x) => emit('warn', e, m, x),
    error: (e, m, x) => emit('error', e, m, x),
    child: (sub) => createLogger({ repo, component: sub, runId, file, stream, format, now }),
    /** start, then ok or fail, with durationMs. Rethrows on failure. */
    async action(name, fn, extra = {}) {
      const t0 = Date.now();
      emit('info', `${name}.start`, name, extra);
      try {
        const result = await fn();
        emit('info', `${name}.ok`, name, { ...extra, durationMs: Date.now() - t0 });
        return result;
      } catch (err) {
        emit('error', `${name}.fail`, err?.message ?? String(err), { ...extra, durationMs: Date.now() - t0 });
        throw err;
      }
    },
  };
}
