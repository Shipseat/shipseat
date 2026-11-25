// The static guard: one statement, SELECT only, no deny-listed keyword outside strings and comments.
// Defence in depth. The database user's permissions are the real boundary.
import { createHash } from 'node:crypto';
import { tokenize } from './tokenizer.mjs';

/**
 * Default deny list, matched case-insensitively against words only (never strings, comments or quoted identifiers).
 * An entry with spaces is a word sequence ("for update"). An entry ending in "*" is a prefix ("xp_*").
 * A column named like one of these must be written as a quoted identifier.
 */
export const DEFAULT_DENY_KEYWORDS = Object.freeze([
  'insert', 'update', 'delete', 'merge', 'upsert', 'truncate', 'into',
  'create', 'alter', 'drop', 'rename', 'comment',
  'grant', 'revoke', 'deny',
  'exec', 'execute', 'call', 'do', 'xp_*', 'sp_*',
  'waitfor', 'lock', 'for update', 'for share', 'for no key update', 'holdlock', 'updlock', 'xlock', 'tablock', 'tablockx', 'paglock', 'rowlock',
  'backup', 'restore', 'shutdown', 'kill', 'dbcc', 'copy', 'load', 'bulk', 'vacuum', 'analyze', 'reindex', 'set', 'declare', 'use',
  'openrowset', 'openquery', 'opendatasource', 'dblink', 'pg_sleep', 'pg_read_file', 'lo_import', 'load_file', 'outfile', 'dumpfile', 'sleep', 'benchmark',
]);

/** Hex sha256 of a string. Used so logs can identify a query without containing it. */
export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

function compileDeny(list) {
  return [...new Set(list.map((k) => k.trim().toLowerCase().replace(/\s+/g, ' ')))].map((entry) => (
    entry.endsWith('*') ? { entry, prefix: entry.slice(0, -1) } : { entry, seq: entry.split(' ') }
  ));
}

function findDenied(words, rules) {
  for (const r of rules) {
    if (r.prefix !== undefined) {
      if (words.some((w) => w.startsWith(r.prefix))) return r.entry;
    } else {
      for (let i = 0; i + r.seq.length <= words.length; i += 1) if (r.seq.every((s, j) => words[i + j] === s)) return r.entry;
    }
  }
  return null;
}

/** True when a SELECT word appears outside every pair of parentheses (the statement after the WITH list). */
function hasTopLevelSelect(tokens) {
  let depth = 0;
  for (const t of tokens) {
    if (t.text === '(' && t.type === 'punct') depth += 1;
    else if (t.text === ')' && t.type === 'punct') depth -= 1;
    else if (depth === 0 && t.type === 'word' && t.text.toLowerCase() === 'select') return true;
  }
  return false;
}

/**
 * checkSql(sql, { denyKeywords }) -> { ok: true } or { ok: false, rule, reason }.
 * denyKeywords are added to the defaults; the defaults cannot be removed.
 * Rules: invalid-input, empty, unterminated, executable-comment, multiple-statements, not-select, deny:<entry>.
 * @param {string} sql
 * @param {{denyKeywords?: string[]}} [policy]
 */
export function checkSql(sql, { denyKeywords = [] } = {}) {
  const deny = (rule, reason) => ({ ok: false, rule, reason });
  if (typeof sql !== 'string') return deny('invalid-input', 'sql must be a string');
  const t = tokenize(sql);
  if (t.error) return deny(t.rule, t.error);
  const { tokens } = t;
  const firstSemi = tokens.findIndex((x) => x.type === 'semi');
  if (firstSemi >= 0 && tokens.slice(firstSemi).some((x) => x.type !== 'semi')) return deny('multiple-statements', 'more than one statement');
  const body = firstSemi >= 0 ? tokens.slice(0, firstSemi) : tokens;
  if (!body.length) return deny('empty', 'no statement');
  const words = body.filter((x) => x.type === 'word').map((x) => x.text.toLowerCase());
  const startsRight = body[0].type === 'word' && (words[0] === 'select' || (words[0] === 'with' && hasTopLevelSelect(body)));
  if (!startsRight) return deny('not-select', 'statement must start with SELECT or WITH ... SELECT');
  const hit = findDenied(words, compileDeny([...DEFAULT_DENY_KEYWORDS, ...denyKeywords]));
  if (hit) return deny(`deny:${hit}`, `keyword "${hit}" is not allowed`);
  return { ok: true };
}
