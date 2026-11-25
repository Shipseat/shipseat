// Redaction and prompt building. Nothing here sends anything; it only prepares text.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { redact } from '@shipseat/log';

export const DEFAULT_PROMPT_FILE = fileURLToPath(new URL('../prompts/review.md', import.meta.url));
export const SYSTEM = 'You are a code reviewer. Reply with one JSON object only.';
const PLACEHOLDERS = ['role', 'changeId', 'headSha', 'title', 'body', 'boundary', 'diff'];
const MARKER = /\[(?:redacted|email)\]/g;
const count = (s) => (s.match(MARKER) ?? []).length;

/**
 * Redact one text: the extra patterns first, then the shared `redact` from @shipseat/log.
 * @param {string} text
 * @param {string[]} extraPatterns regular expression sources
 * @returns {{text: string, count: number}} count of replacements (never the matches themselves)
 */
export function redactText(text, extraPatterns = []) {
  let out = text;
  let n = 0;
  for (const source of extraPatterns) out = out.replace(new RegExp(source, 'g'), () => { n += 1; return '[redacted]'; });
  const before = count(out);
  out = redact(out);
  return { text: out, count: n + count(out) - before };
}

/** Read the prompt template; it must contain the diff and boundary placeholders. */
export function loadTemplate(file) {
  const path = file ?? DEFAULT_PROMPT_FILE;
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (err) { throw new Error(`cannot read prompt file ${path}: ${err.message}`); }
  for (const key of ['diff', 'boundary']) if (!text.includes(`{{${key}}}`)) throw new Error(`prompt file ${path} must contain {{${key}}}`);
  return text;
}

/**
 * Fill the template in one pass, so placeholder text inside the diff or title is never expanded.
 * The diff sits between lines carrying a fresh random boundary that the diff cannot contain.
 * @param {string} template
 * @param {{role?: string, change: {id: string, headSha: string, title: string, body?: string}, diff: string}} input texts already redacted
 */
export function buildPrompt(template, { role = 'general reviewer', change, diff }) {
  let boundary = `DIFF-${randomUUID()}`;
  while (diff.includes(boundary)) boundary = `DIFF-${randomUUID()}`;
  const values = { role, changeId: String(change.id), headSha: change.headSha, title: change.title, body: change.body || '(none)', boundary, diff };
  return template.replace(new RegExp(`\\{\\{(${PLACEHOLDERS.join('|')})\\}\\}`, 'g'), (_, key) => values[key]);
}
