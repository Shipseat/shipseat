// SQL tokenizer for the guard. It does not parse SQL; it only separates words, strings,
// quoted identifiers and statement separators, and drops comments, so rules never fire on text
// that is inside a string, identifier or comment.

const SPACE = /\s/u;
const WORD_CHAR = /[\p{L}\p{N}_@#$]/u;
const QUOTES = { "'": ["'", 'string'], '"': ['"', 'ident'], '`': ['`', 'ident'], '[': [']', 'ident'] };

/** Scan a quoted run starting at `start` (the opening quote). Doubled closers are escapes. Returns end offset or -1. */
function scanQuoted(sql, start, close) {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === close) {
      if (sql[i + 1] === close) { i += 2; continue; }
      return i + 1;
    }
    i += 1;
  }
  return -1;
}

/**
 * tokenize(sql) -> { tokens } or { error, rule }.
 * Token: { type: 'word' | 'string' | 'ident' | 'punct' | 'semi', text, offset }.
 * Block comments nest. A block comment that opens with "!" or "+" (executable or hint comments in some dialects) is an error.
 * @param {string} sql
 */
export function tokenize(sql) {
  const tokens = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (SPACE.test(c)) { i += 1; continue; }
    if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i += 1;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const start = i;
      if (sql[i + 2] === '!' || sql[i + 2] === '+') return { error: `executable or hint comment at offset ${start}`, rule: 'executable-comment' };
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth += 1; i += 2; } else if (sql[i] === '*' && sql[i + 1] === '/') { depth -= 1; i += 2; } else i += 1;
      }
      if (depth > 0) return { error: `unterminated block comment at offset ${start}`, rule: 'unterminated' };
      continue;
    }
    const quote = QUOTES[c];
    if (quote) {
      const end = scanQuoted(sql, i, quote[0]);
      if (end < 0) return { error: `unterminated ${quote[1]} starting at offset ${i}`, rule: 'unterminated' };
      tokens.push({ type: quote[1], text: sql.slice(i, end), offset: i });
      i = end;
      continue;
    }
    if (c === ';') { tokens.push({ type: 'semi', text: c, offset: i }); i += 1; continue; }
    if (WORD_CHAR.test(c)) {
      const start = i;
      while (i < sql.length && WORD_CHAR.test(sql[i])) i += 1;
      tokens.push({ type: 'word', text: sql.slice(start, i), offset: start });
      continue;
    }
    tokens.push({ type: 'punct', text: c, offset: i });
    i += 1;
  }
  return { tokens };
}
