// A small shell tokenizer: splits a command line into simple commands (arrays of words).
// Respects quotes and escapes, splits on && || ; | & newline and subshell parens, descends into
// $(...) and backticks, and skips heredoc bodies. It is a seatbelt, not a full shell parser.

const MAX_DEPTH = 5;

function skipDouble(s, i) {
  while (i < s.length) {
    if (s[i] === '\\') i += 2;
    else if (s[i] === '"') return i + 1;
    else i++;
  }
  return s.length;
}

/** Index of the `)` matching an already-opened `(` whose body starts at `start`. */
function matchParen(s, start) {
  let depth = 1;
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') i += 2;
    else if (c === "'") { const j = s.indexOf("'", i + 1); i = j < 0 ? s.length : j + 1; }
    else if (c === '"') i = skipDouble(s, i + 1);
    else { if (c === '(') depth++; else if (c === ')' && --depth === 0) return i; i++; }
  }
  return s.length;
}

function matchTick(s, start) {
  let i = start;
  while (i < s.length) {
    if (s[i] === '\\') i += 2;
    else if (s[i] === '`') return i;
    else i++;
  }
  return s.length;
}

function readDouble(s, start, nested) {
  let out = '';
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') return [out, i + 1];
    if (c === '\\') {
      const d = s[i + 1];
      if (d === '\n') { i += 2; continue; }
      if (d !== undefined && '"\\$`'.includes(d)) { out += d; i += 2; continue; }
    } else if (c === '$' && s[i + 1] === '(') {
      const e = matchParen(s, i + 2);
      nested.push(s.slice(i + 2, e));
      i = e + 1;
      continue;
    } else if (c === '`') {
      const e = matchTick(s, i + 1);
      nested.push(s.slice(i + 1, e));
      i = e + 1;
      continue;
    }
    out += c;
    i++;
  }
  return [out, i];
}

function skipHeredoc(s, start, { delim, strip }) {
  let i = start;
  while (i < s.length) {
    const eol = s.indexOf('\n', i);
    const line = s.slice(i, eol < 0 ? s.length : eol).replace(/\r$/, '');
    i = eol < 0 ? s.length : eol + 1;
    if ((strip ? line.trim() : line) === delim) break;
  }
  return i;
}

/**
 * Split a command line into simple commands, each an array of unquoted words.
 * Commands found inside $(...) and backticks are appended after the outer ones.
 * @param {string} input
 * @returns {string[][]}
 */
export function splitCommands(input, depth = 0) {
  const s = String(input);
  const out = [];
  const nested = [];
  const heredocs = [];
  let words = [];
  let word = '';
  let inWord = false;
  const endWord = () => { if (inWord) { words.push(word); word = ''; inWord = false; } };
  const endCommand = () => { endWord(); if (words.length) out.push(words); words = []; };

  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      const end = j < 0 ? s.length : j;
      word += s.slice(i + 1, end); inWord = true; i = end + 1;
    } else if (c === '"') {
      const [text, next] = readDouble(s, i + 1, nested);
      word += text; inWord = true; i = next;
    } else if (c === '\\') {
      if (s[i + 1] !== '\n' && i + 1 < s.length) { word += s[i + 1]; inWord = true; }
      i += 2;
    } else if (c === '$' && s[i + 1] === '(') {
      const e = matchParen(s, i + 2);
      nested.push(s.slice(i + 2, e)); inWord = true; i = e + 1;
    } else if (c === '`') {
      const e = matchTick(s, i + 1);
      nested.push(s.slice(i + 1, e)); inWord = true; i = e + 1;
    } else if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<' && s[i - 1] !== '<') {
      let j = i + 2;
      const strip = s[j] === '-';
      if (strip) j++;
      while (s[j] === ' ' || s[j] === '\t') j++;
      let delim = '';
      while (j < s.length && !/[\s;|&()<>]/.test(s[j])) {
        if (s[j] === "'" || s[j] === '"') { const k = s.indexOf(s[j], j + 1); const end = k < 0 ? s.length : k; delim += s.slice(j + 1, end); j = end + 1; } else delim += s[j++];
      }
      heredocs.push({ delim, strip });
      i = j;
    } else if (c === '\n') {
      endCommand(); i++;
      for (const h of heredocs) i = skipHeredoc(s, i, h);
      heredocs.length = 0;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      endWord(); i++;
    } else if (c === '#' && !inWord) {
      while (i < s.length && s[i] !== '\n') i++;
    } else if (c === '&' && (s[i - 1] === '>' || s[i - 1] === '<' || s[i + 1] === '>')) {
      word += c; inWord = true; i++;
    } else if (';|&()'.includes(c)) {
      endCommand(); i++;
    } else {
      word += c; inWord = true; i++;
    }
  }
  endCommand();
  if (depth < MAX_DEPTH) for (const body of nested) out.push(...splitCommands(body, depth + 1));
  return out;
}
