// The verdict schema. Model output is untrusted until it passes validateVerdict.
export const VERDICTS = ['approve', 'request-changes', 'comment'];
export const SEVERITIES = ['blocker', 'major', 'minor', 'nit'];
export const MAX_SUMMARY = 2000;
export const MAX_MESSAGE = 1000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const unknown = (o, allowed, where) => Object.keys(o).filter((k) => !allowed.includes(k)).map((k) => `${where}: unknown field ${k}`);

/**
 * Strict check of one reviewer output. A JSON string is parsed first.
 * @param {unknown} output
 * @returns {{ok: true, value: object} | {ok: false, errors: string[]}}
 */
export function validateVerdict(output) {
  let v = output;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return { ok: false, errors: ['output is not valid JSON'] }; }
  }
  if (!isObj(v)) return { ok: false, errors: ['output must be a JSON object'] };
  const errors = unknown(v, ['verdict', 'summary', 'findings'], 'output');
  if (!VERDICTS.includes(v.verdict)) errors.push(`verdict must be one of ${VERDICTS.join(', ')}`);
  if (typeof v.summary !== 'string' || v.summary.length > MAX_SUMMARY) errors.push(`summary must be a string of at most ${MAX_SUMMARY} characters`);
  if (!Array.isArray(v.findings)) errors.push('findings must be an array');
  else v.findings.forEach((f, i) => {
    const where = `findings[${i}]`;
    if (!isObj(f)) { errors.push(`${where} must be an object`); return; }
    errors.push(...unknown(f, ['severity', 'file', 'line', 'message'], where));
    if (!SEVERITIES.includes(f.severity)) errors.push(`${where}.severity must be one of ${SEVERITIES.join(', ')}`);
    if (typeof f.file !== 'string' || !f.file) errors.push(`${where}.file must be a non-empty string`);
    if (f.line !== undefined && !(Number.isInteger(f.line) && f.line >= 1)) errors.push(`${where}.line must be a positive integer`);
    if (typeof f.message !== 'string' || !f.message || f.message.length > MAX_MESSAGE) errors.push(`${where}.message must be a string of 1 to ${MAX_MESSAGE} characters`);
  });
  return errors.length ? { ok: false, errors } : { ok: true, value: v };
}
