// Shipseat log contract, protocol 1.
// One JSON line per event: ts (UTC ISO), level, repo, component, runId, event, message.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const LOG_PROTOCOL = 1;
export const LEVELS = ['debug', 'info', 'warn', 'error'];
export const REQUIRED_FIELDS = ['ts', 'level', 'repo', 'component', 'runId', 'event', 'message'];

const SECRET_KEY = /(pass(word)?|secret|token|api[-_]?key|authorization|cookie|private[-_]?key)/i;
const VALUE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Redact secrets and personal identifiers from any value (deep). */
export function redact(value, key = '') {
  if (typeof value === 'string') {
    if (SECRET_KEY.test(key)) return '[redacted]';
    let out = value.replace(EMAIL, '[email]');
    for (const p of VALUE_PATTERNS) out = out.replace(p, '[redacted]');
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  }
  return SECRET_KEY.test(key) && value != null ? '[redacted]' : value;
}

export function validateLine(line) {
  const errors = [];
  for (const f of REQUIRED_FIELDS) if (typeof line?.[f] !== 'string' || !line[f]) errors.push(`missing ${f}`);
  if (line?.ts && (!/Z$/.test(line.ts) || Number.isNaN(Date.parse(line.ts)))) errors.push('ts must be UTC ISO');
  if (line?.level && !LEVELS.includes(line.level)) errors.push(`bad level ${line.level}`);
  return errors;
}

export function prettyFormat(l) {
  const { ts, level, repo, component, runId, event, message, ...rest } = l;
  const extra = Object.keys(rest).length ? ' ' + JSON.stringify(rest) : '';
  return `${ts.slice(11, 19)} ${level.toUpperCase().padEnd(5)} ${repo}/${component} ${event} ${message}${extra}`;
}

/**
 * createLogger({ repo, component, runId?, file?, stream?, format? })
 * stream: object with write(string), default process.stdout; null disables screen output.
 * format: 'json' (default) or 'pretty' for the screen only; files are always JSON.
 */
export function createLogger({ repo, component, runId = randomUUID(), file, stream = process.stdout, format = 'json', now = () => new Date() }) {
  if (!repo || !component) throw new Error('logger needs repo and component');
  if (file) mkdirSync(dirname(file), { recursive: true });

  const emit = (level, event, message, extra = {}) => {
    const line = { ts: now().toISOString(), level, repo, component, runId, event, message: redact(String(message)), ...redact(extra) };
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
