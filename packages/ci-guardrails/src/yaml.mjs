// Parser for the YAML subset used by CI workflow files. No dependencies.
// Supported: block mappings and sequences, plain/quoted scalars, block scalars (| and >),
// comments, flow sequences of scalars, empty {} and [], a leading "---".
// Anything else (anchors, aliases, tags, merge keys, complex keys, multi-line flow or quoted
// scalars, multiple documents, tab indentation) throws UnsupportedYaml. It never guesses.

/** Thrown for a construct outside the supported subset. `line` is 1-based. */
export class UnsupportedYaml extends Error {
  constructor(line, what) {
    super(`line ${line}: unsupported YAML (${what})`);
    this.name = 'UnsupportedYaml';
    this.line = line;
    this.what = what;
  }
}

const TOKEN_START = /[\s[{,]/;

function skipQuoted(s, i, q) {
  for (i += 1; i < s.length; i++) {
    if (q === '"' && s[i] === '\\') i++;
    else if (s[i] === q) {
      if (q === "'" && s[i + 1] === "'") i++;
      else return i;
    }
  }
  return -1;
}

function stripComment(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if ((c === '"' || c === "'") && (i === 0 || TOKEN_START.test(s[i - 1]))) {
      const end = skipQuoted(s, i, c);
      if (end < 0) return s;
      i = end;
    } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function findKeyColon(s) {
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if ((c === '"' || c === "'") && (i === 0 || TOKEN_START.test(s[i - 1]))) {
      const end = skipQuoted(s, i, c);
      if (end < 0) return -1;
      i = end;
    } else if (c === ':' && (i === s.length - 1 || s[i + 1] === ' ')) return i;
  }
  return -1;
}

const scalar = (value, line, extra = {}) => ({ type: 'scalar', value, line, ...extra });
const isSeqLine = (t) => t === '-' || t.startsWith('- ');

function unquote(text, line) {
  const q = text[0];
  const end = skipQuoted(text, 0, q);
  if (end < 0) throw new UnsupportedYaml(line, 'multi-line quoted scalar');
  if (text.slice(end + 1).trim()) throw new UnsupportedYaml(line, 'text after quoted scalar');
  const raw = text.slice(0, end + 1);
  if (q === "'") return raw.slice(1, -1).replaceAll("''", "'");
  try { return JSON.parse(raw); } catch { throw new UnsupportedYaml(line, 'escape sequence in double-quoted scalar'); }
}

function plainOrQuoted(text, line) {
  if (text[0] === '"' || text[0] === "'") return scalar(unquote(text, line), line, { quoted: true });
  if (text[0] === '&') throw new UnsupportedYaml(line, 'anchor');
  if (text[0] === '*') throw new UnsupportedYaml(line, 'alias');
  if (text[0] === '!') throw new UnsupportedYaml(line, 'tag');
  if (text[0] === '@' || text[0] === '`' || text[0] === '%') throw new UnsupportedYaml(line, `reserved indicator ${text[0]}`);
  return scalar(text === '~' || text === 'null' ? null : text, line, { quoted: false });
}

function flowSeq(text, line) {
  if (!text.endsWith(']')) throw new UnsupportedYaml(line, 'multi-line flow sequence');
  const inner = text.slice(1, -1);
  const items = [];
  let start = 0;
  for (let i = 0; i <= inner.length; i++) {
    const c = inner[i];
    if ((c === '"' || c === "'") && (i === start || TOKEN_START.test(inner[i - 1]))) {
      const end = skipQuoted(inner, i, c);
      if (end < 0) throw new UnsupportedYaml(line, 'unterminated quote in flow sequence');
      i = end;
    } else if (c === ',' || i === inner.length) {
      const part = inner.slice(start, i).trim();
      start = i + 1;
      if (!part) continue;
      if (part[0] === '[' || part[0] === '{') throw new UnsupportedYaml(line, 'nested flow collection');
      items.push(plainOrQuoted(part, line));
    }
  }
  return { type: 'seq', items, line };
}

class Parser {
  constructor(text) {
    this.lines = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split(/\r?\n/);
    this.i = 0;
  }

  /** Next meaningful line without consuming it, or null at the end. */
  peek() {
    while (this.i < this.lines.length) {
      const raw = this.lines[this.i];
      const text = stripComment(raw).trim();
      if (!text) { this.i++; continue; }
      const lead = raw.match(/^[ \t]*/)[0];
      const line = this.i + 1;
      if (lead.includes('\t')) throw new UnsupportedYaml(line, 'tab indentation');
      if (lead.length === 0 && (text === '---' || text === '...' || text.startsWith('--- '))) throw new UnsupportedYaml(line, 'multiple documents');
      if (lead.length === 0 && text[0] === '%') throw new UnsupportedYaml(line, 'directive');
      return { index: this.i, indent: lead.length, text, line };
    }
    return null;
  }

  parseDocument() {
    const first = this.peekRaw();
    if (first) this.lines[first.index] = '';
    const top = this.peek();
    if (!top) return scalar(null, 1);
    const node = this.parseBlock(top.indent, -1);
    const rest = this.peek();
    if (rest) throw new UnsupportedYaml(rest.line, 'unexpected content or inconsistent indentation');
    return node;
  }

  /** A leading "---" marker line, if the document starts with one. */
  peekRaw() {
    for (let k = 0; k < this.lines.length; k++) {
      const t = stripComment(this.lines[k]).trim();
      if (t) return t === '---' ? { index: k } : null;
    }
    return null;
  }

  parseBlock(indent, parent) {
    const line = this.peek();
    if (line.text.startsWith('? ')) throw new UnsupportedYaml(line.line, 'complex mapping key');
    if (isSeqLine(line.text)) return this.parseSeq(indent);
    if (findKeyColon(line.text) >= 0) return this.parseMap(indent);
    this.i++;
    return this.inline(line.text, line.line, parent);
  }

  parseSeq(indent) {
    const items = [];
    const startLine = this.peek().line;
    for (;;) {
      const line = this.peek();
      if (!line || line.indent < indent || !isSeqLine(line.text)) break;
      if (line.indent > indent) throw new UnsupportedYaml(line.line, 'inconsistent indentation');
      if (line.text === '-') {
        this.i++;
        const next = this.peek();
        items.push(next && next.indent > indent ? this.parseBlock(next.indent, indent) : scalar(null, line.line));
        continue;
      }
      const raw = this.lines[line.index];
      const spaces = raw.slice(indent + 1).match(/^ */)[0].length;
      const offset = indent + 1 + spaces;
      // Re-read the item as if it started at its own column, so "- key: v" opens a nested mapping.
      this.lines[line.index] = ' '.repeat(offset) + raw.slice(offset);
      items.push(this.parseBlock(offset, indent));
    }
    return { type: 'seq', items, line: startLine };
  }

  parseMap(indent) {
    const entries = [];
    const startLine = this.peek().line;
    for (;;) {
      const line = this.peek();
      if (!line || line.indent < indent) break;
      if (line.indent > indent) throw new UnsupportedYaml(line.line, 'inconsistent indentation');
      const colon = findKeyColon(line.text);
      if (colon < 0 || isSeqLine(line.text)) throw new UnsupportedYaml(line.line, 'expected "key: value"');
      const keyText = line.text.slice(0, colon).trim();
      if (keyText === '<<') throw new UnsupportedYaml(line.line, 'merge key');
      const key = plainOrQuoted(keyText, line.line).value;
      if (typeof key !== 'string') throw new UnsupportedYaml(line.line, 'empty mapping key');
      if (entries.some((e) => e.key === key)) throw new UnsupportedYaml(line.line, `duplicate key ${key}`);
      const rest = line.text.slice(colon + 1).trim();
      this.i++;
      let value;
      if (!rest) {
        const next = this.peek();
        if (next && next.indent > indent) value = this.parseBlock(next.indent, indent);
        else if (next && next.indent === indent && isSeqLine(next.text)) value = this.parseSeq(indent);
        else value = scalar(null, line.line);
      } else {
        value = this.inline(rest, line.line, indent);
        const next = this.peek();
        if (next && next.indent > indent && !value.body) throw new UnsupportedYaml(next.line, 'multi-line plain or quoted scalar');
      }
      entries.push({ key, line: line.line, value });
    }
    return { type: 'map', entries, line: startLine };
  }

  /** A value on the same line as its key or dash. The header line is already consumed. */
  inline(text, line, parent) {
    if (text[0] === '|' || text[0] === '>') return this.blockScalar(text, line, parent);
    if (text === '{}') return { type: 'map', entries: [], line };
    if (text === '[]') return { type: 'seq', items: [], line };
    if (text[0] === '{') throw new UnsupportedYaml(line, 'flow mapping');
    if (text[0] === '[') return flowSeq(text, line);
    return plainOrQuoted(text, line);
  }

  blockScalar(header, line, parent) {
    const m = /^([|>])([1-9]?[+-]?|[+-][1-9]?)$/.exec(header);
    if (!m) throw new UnsupportedYaml(line, `block scalar header ${header}`);
    const body = [];
    let blockIndent = -1;
    while (this.i < this.lines.length) {
      const raw = this.lines[this.i];
      if (!raw.trim()) { body.push({ text: '', line: this.i + 1 }); this.i++; continue; }
      const ind = raw.match(/^ */)[0].length;
      if (ind <= parent || (blockIndent >= 0 && ind < blockIndent)) break;
      if (blockIndent < 0) blockIndent = ind;
      body.push({ text: raw.slice(blockIndent), line: this.i + 1 });
      this.i++;
    }
    while (body.length && !body.at(-1).text) body.pop();
    let value;
    if (m[1] === '|') value = body.map((b) => b.text).join('\n');
    else {
      value = '';
      body.forEach((b, k) => {
        if (k === 0) value = b.text;
        else if (!b.text) value += '\n';
        else value += value.endsWith('\n') || !value ? b.text : ` ${b.text}`;
      });
    }
    if (!m[2].includes('-') && body.length) value += '\n';
    return scalar(value, body[0]?.line ?? line, { quoted: false, body });
  }
}

/**
 * Parse YAML text into nodes: {type:'map', entries:[{key,line,value}], line},
 * {type:'seq', items, line}, {type:'scalar', value, line, quoted, body?}.
 * `body` (block scalars only) lists {text, line} for each content line.
 * @param {string} text
 * @returns {object} root node
 * @throws {UnsupportedYaml}
 */
export function parseYaml(text) {
  return new Parser(text).parseDocument();
}

/** The entry {key, line, value} for `key` in a mapping node, or undefined. */
export const entry = (node, key) => (node?.type === 'map' ? node.entries.find((e) => e.key === key) : undefined);
/** The value node for `key`, or undefined. */
export const get = (node, key) => entry(node, key)?.value;
/** The items of a sequence node, else []. */
export const items = (node) => (node?.type === 'seq' ? node.items : []);
/** A scalar node's value as a string, else undefined. */
export const str = (node) => (node?.type === 'scalar' && node.value !== null ? String(node.value) : undefined);

/** Convert a node tree to plain JS values (for tests and callers that do not need lines). */
export function toJs(node) {
  if (node.type === 'scalar') return node.value;
  if (node.type === 'seq') return node.items.map(toJs);
  return Object.fromEntries(node.entries.map((e) => [e.key, toJs(e.value)]));
}
