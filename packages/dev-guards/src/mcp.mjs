// MCP configuration: generate and idempotently merge a repo .mcp.json from a declarative server list.
// Servers carry environment variable NAMES only; the file gets ${NAME} references, never values.
import { isDeepStrictEqual } from 'node:util';
import { redact } from '@shipseat/log';

export const MCP_MARK = 'dev-guards';
const SERVER_KEYS = ['name', 'command', 'args', 'env'];
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\|\/|~)/;
const LONG_TOKEN = /(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{32,}/;

const isAbsolutePath = (s) => ABSOLUTE.test(s) || ABSOLUTE.test(s.slice(s.indexOf('=') + 1));

function secretProblem(arg, prev) {
  if (redact(arg) !== arg || LONG_TOKEN.test(arg)) return 'looks like a literal secret';
  const eq = arg.indexOf('=');
  if (arg.startsWith('-') && eq > 0 && redact(arg.slice(eq + 1), arg.slice(0, eq)) !== arg.slice(eq + 1)) return 'is a secret-named option with a literal value';
  if (prev?.startsWith('-') && !arg.startsWith('-') && redact(arg, prev) !== arg) return `is a literal value for secret-named option ${prev}`;
  return null;
}

/** Returns error strings for a declarative server list; empty means valid. */
export function validateMcpServers(list) {
  if (!Array.isArray(list)) return ['mcpServers must be a list'];
  const e = [];
  const seen = new Set();
  list.forEach((s, i) => {
    const where = `mcpServers[${i}]`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) { e.push(`${where} must be an object`); return; }
    for (const k of Object.keys(s)) if (!SERVER_KEYS.includes(k)) e.push(`${where}: unknown key ${k}`);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(s.name ?? '')) { e.push(`${where}: name must be 1-64 letters, digits, - or _`); return; }
    const w = `${where} "${s.name}"`;
    if (seen.has(s.name)) e.push(`${w}: duplicate name`);
    seen.add(s.name);
    if (typeof s.command !== 'string' || !s.command) e.push(`${w}: command required`);
    else if (isAbsolutePath(s.command)) e.push(`${w}: command is an absolute path; use a command on PATH`);
    if (s.args !== undefined && !(Array.isArray(s.args) && s.args.every((a) => typeof a === 'string'))) e.push(`${w}: args must be a list of strings`);
    else (s.args ?? []).forEach((a, k) => {
      if (isAbsolutePath(a)) e.push(`${w}: args[${k}] is an absolute path; use a path relative to the repository`);
      const problem = secretProblem(a, s.args[k - 1]);
      if (problem) e.push(`${w}: args[${k}] ${problem}; pass it through env by name`);
    });
    if (s.env !== undefined && !(Array.isArray(s.env) && s.env.every((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)))) e.push(`${w}: env must be a list of variable NAMES, never values`);
  });
  return e;
}

/** The .mcp.json entry for one declared server. */
export function toEntry(s) {
  const entry = { command: s.command, args: s.args ?? [] };
  if (s.env?.length) entry.env = Object.fromEntries(s.env.map((n) => [n, `\${${n}}`]));
  entry._managedBy = MCP_MARK;
  return entry;
}

/**
 * Merge declared servers into an existing .mcp.json object. Adds or updates its own entries,
 * removes its own entries that are no longer declared, and never touches anything else.
 * Throws when a declared name collides with a server it did not add.
 * @returns {{next: object, changes: {action: 'add'|'update'|'remove'|'unchanged', name: string, entry?: object}[]}}
 */
export function planMcp(existing, servers) {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) throw new Error('.mcp.json must be a JSON object');
  if (existing.mcpServers !== undefined && (typeof existing.mcpServers !== 'object' || existing.mcpServers === null || Array.isArray(existing.mcpServers))) throw new Error('.mcp.json: mcpServers must be an object');
  const next = structuredClone(existing);
  const map = (next.mcpServers ??= {});
  const changes = [];
  const wanted = new Set(servers.map((s) => s.name));
  for (const s of servers) {
    const entry = toEntry(s);
    const current = map[s.name];
    if (current && current._managedBy !== MCP_MARK) throw new Error(`.mcp.json: server "${s.name}" already exists and was not added by dev-guards; rename or remove it`);
    if (!current) changes.push({ action: 'add', name: s.name, entry });
    else if (!isDeepStrictEqual(current, entry)) changes.push({ action: 'update', name: s.name, entry });
    else changes.push({ action: 'unchanged', name: s.name });
    map[s.name] = entry;
  }
  for (const [name, entry] of Object.entries(map)) {
    if (entry?._managedBy === MCP_MARK && !wanted.has(name)) { delete map[name]; changes.push({ action: 'remove', name }); }
  }
  return { next, changes };
}
