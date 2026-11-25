// Configuration for dev-guards (dev-guards.config.json). Unknown keys are rejected.
import { existsSync, readFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { validateMcpServers } from './mcp.mjs';

export const CONFIG_FILE = 'dev-guards.config.json';

/** Rule ids that can be switched off under `rules`. Force push is controlled by `blockForcePush`. */
export const RULE_IDS = [
  'push-protected', 'reset-hard', 'clean-force', 'discard-all', 'branch-force-delete',
  'no-verify', 'rebase-protected', 'config-user', 'filter-branch', 'reflog-expire', 'gc-prune',
];

export const DEFAULTS = Object.freeze({
  protectedBranches: ['main', 'master'],
  blockForcePush: 'protected',
  rules: Object.freeze(Object.fromEntries(RULE_IDS.map((id) => [id, true]))),
  // Matched against each simple command (env prefixes and sudo/env wrappers removed), so a mention inside echo does not count.
  testCommandPatterns: [
    '^npm\\s+(run\\s+)?test\\b', '^node\\s+--test\\b', '^(python3?\\s+-m\\s+)?pytest\\b', '^go\\s+test\\b',
    '^cargo\\s+test\\b', '^dotnet\\s+test\\b', '^make\\s+test\\b',
  ],
  maxFailuresBeforePushBlock: 3,
  pushExemptBranches: [],
  stateDir: '.dev-guards',
  mcpServers: [],
});

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isStrList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string' && s);

/** Fill every missing setting with its default. Does not validate. */
export function withDefaults(config = {}) {
  return { ...DEFAULTS, ...config, rules: { ...DEFAULTS.rules, ...config.rules } };
}

/** Returns a list of error strings; empty means valid. */
export function validateConfig(c) {
  if (!isObj(c)) return ['config must be an object'];
  const e = Object.keys(c).filter((k) => !(k in DEFAULTS)).map((k) => `unknown key ${k}`);
  if (c.protectedBranches !== undefined && !isStrList(c.protectedBranches)) e.push('protectedBranches must be a list of branch names');
  if (c.blockForcePush !== undefined && !['protected', 'all', 'off'].includes(c.blockForcePush)) e.push('blockForcePush must be protected, all or off');
  if (c.rules !== undefined) {
    if (!isObj(c.rules)) e.push('rules must be an object');
    else for (const [k, v] of Object.entries(c.rules)) {
      if (!RULE_IDS.includes(k)) e.push(`rules.${k}: unknown rule (known: ${RULE_IDS.join(', ')})`);
      else if (typeof v !== 'boolean') e.push(`rules.${k} must be true or false`);
    }
  }
  if (c.testCommandPatterns !== undefined) {
    if (!isStrList(c.testCommandPatterns)) e.push('testCommandPatterns must be a list of regular expression strings');
    else for (const p of c.testCommandPatterns) { try { new RegExp(p); } catch (err) { e.push(`testCommandPatterns: ${p} is not a valid regular expression (${err.message})`); } }
  }
  const max = c.maxFailuresBeforePushBlock;
  if (max !== undefined && !(Number.isInteger(max) && max >= 1)) e.push('maxFailuresBeforePushBlock must be an integer >= 1');
  if (c.pushExemptBranches !== undefined && !isStrList(c.pushExemptBranches)) e.push('pushExemptBranches must be a list of branch names');
  if (c.stateDir !== undefined && !(typeof c.stateDir === 'string' && c.stateDir && !isAbsolute(c.stateDir) && !c.stateDir.split(/[\\/]/).includes('..'))) e.push('stateDir must be a relative path without ..');
  if (c.mcpServers !== undefined) e.push(...validateMcpServers(c.mcpServers));
  return e;
}

/**
 * Load `<root>/dev-guards.config.json` (or `file`), merged over the defaults.
 * A missing file means defaults. An unreadable or invalid file throws an error naming the file.
 */
export function loadConfig(root, file = join(root, CONFIG_FILE)) {
  if (!existsSync(file)) return withDefaults();
  let parsed;
  try { parsed = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`${file}: cannot read as JSON (${err.message})`); }
  const errors = validateConfig(parsed);
  if (errors.length) throw new Error(`${file}: ${errors.join('; ')}`);
  return withDefaults(parsed);
}
