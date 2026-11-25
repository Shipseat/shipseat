// Result paths, expectation ops, {{name}} interpolation and secret redaction.
import { isDeepStrictEqual } from 'node:util';
import { redact } from '@shipseat/log';

export const OP_NAMES = ['equals', 'notEquals', 'contains', 'matches', 'exists', 'lt', 'gt', 'oneOf'];
const TOKENS = /[^.[\]]+|\[\d+\]/g;
const REF = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const WHOLE_REF = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/;

/** Thrown when a step uses {{name}} that nothing saved. */
export class UnresolvedReference extends Error {
  constructor(name) {
    super(`unresolved reference {{${name}}}`);
    this.refName = name;
  }
}

/** Look up `a.b[0].c` in obj. Header names are matched lower-case. Returns { found, value }. */
export function getPath(obj, path) {
  const parts = String(path).match(TOKENS) ?? [];
  if (!parts.length) return { found: false };
  let cur = obj;
  for (const [i, raw] of parts.entries()) {
    if (raw.startsWith('[')) {
      const n = Number(raw.slice(1, -1));
      if (!Array.isArray(cur) || n >= cur.length) return { found: false };
      cur = cur[n];
    } else {
      const key = i === 1 && parts[0] === 'headers' ? raw.toLowerCase() : raw;
      if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, key)) return { found: false };
      cur = cur[key];
    }
  }
  return { found: true, value: cur };
}

const COMPARE = {
  equals: (a, e) => isDeepStrictEqual(a, e),
  notEquals: (a, e) => !isDeepStrictEqual(a, e),
  contains: (a, e) => (typeof a === 'string' ? typeof e === 'string' && a.includes(e) : Array.isArray(a) && a.some((x) => isDeepStrictEqual(x, e))),
  lt: (a, e) => typeof a === 'number' && a < e,
  gt: (a, e) => typeof a === 'number' && a > e,
  oneOf: (a, e) => Array.isArray(e) && e.some((x) => isDeepStrictEqual(a, x)),
  matches: (a, e, path) => {
    let re;
    try { re = new RegExp(e); } catch { throw new Error(`expect ${path}: invalid pattern ${JSON.stringify(e)}`); }
    return (typeof a === 'string' || typeof a === 'number') && re.test(String(a));
  },
};

/** Check one expectation against a result. Returns null when it holds, else { path, op, expected, actual }. */
export function checkExpect(result, { path, op, value }) {
  const { found, value: actual } = getPath(result, path);
  if (op === 'exists') {
    const want = value ?? true;
    return found === want ? null : { path, op, expected: want, actual: found };
  }
  if (!found) return { path, op, expected: value, actual: '<missing>' };
  return COMPARE[op](actual, value, path) ? null : { path, op, expected: value, actual };
}

const show = (v) => { const s = v === undefined ? 'undefined' : JSON.stringify(v); return s.length > 200 ? `${s.slice(0, 200)}...` : s; };

/** One-line description of a failed expectation. */
export const describeFailure = (f) => `${f.path} ${f.op} ${show(f.expected)}, actual ${show(f.actual)}`;

/** Replace {{name}} in every string of value. A string that is only one reference keeps the saved value's type. */
export function interpolate(value, vars) {
  const get = (name) => {
    if (!Object.hasOwn(vars, name)) throw new UnresolvedReference(name);
    return vars[name];
  };
  if (typeof value === 'string') {
    const whole = WHOLE_REF.exec(value);
    if (whole) return get(whole[1]);
    return value.replace(REF, (_, name) => { const v = get(name); return typeof v === 'object' ? JSON.stringify(v) : String(v); });
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, vars)]));
  return value;
}

/** Redact secrets by key and pattern (shared log rules) and every literal secret value in `secrets`. */
export function redactValue(value, secrets = []) {
  const out = redact(value);
  const literals = secrets.filter((s) => typeof s === 'string' && s);
  if (!literals.length) return out;
  if (typeof out === 'string') return literals.reduce((acc, lit) => acc.split(lit).join('[redacted]'), out);
  const json = literals.reduce((acc, lit) => acc.split(JSON.stringify(lit).slice(1, -1)).join('[redacted]'), JSON.stringify(out) ?? 'null');
  return JSON.parse(json);
}

/** Redact a failed expectation. The last path segment counts as the key, so a failing check on body.password hides both values. */
export function redactFailure(f, secrets = []) {
  const key = String(f.path).match(TOKENS)?.filter((t) => !t.startsWith('[')).at(-1) ?? 'value';
  const hide = (v) => redactValue({ [key]: v }, secrets)[key];
  return { ...f, expected: hide(f.expected), actual: hide(f.actual) };
}
