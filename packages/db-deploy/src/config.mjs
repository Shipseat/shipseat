// Configuration: defaults, validation (unknown keys rejected) and loading.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const DEFAULT_CONFIG_FILE = 'db-deploy.config.json';
export const DEFAULTS = Object.freeze({
  root: 'db',
  engine: 'sql',
  catalogs: ['main'],
  kindOrder: ['schema', 'static-data', 'non-prod', 'maintenance'],
  productionEnvironments: ['prod', 'production'],
  forbidden: {},
  ledgerTable: 'deploy_ledger',
  engineOptions: {},
});
export const NON_PROD_KIND = 'non-prod';
export const MAINTENANCE_KIND = 'maintenance';

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const TABLE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const segmentList = (v, what, e) => {
  if (!Array.isArray(v) || !v.length || !v.every((s) => typeof s === 'string' && SEGMENT.test(s))) e.push(`${what} must be a non-empty array of names (letters, digits, - _; used as directory names)`);
  else if (new Set(v).size !== v.length) e.push(`${what} has duplicates`);
};

/** Returns a list of error strings for a config object (defaults already applied); empty = valid. */
export function validateConfig(c) {
  const e = [];
  if (!isObj(c)) return ['config must be an object'];
  for (const k of Object.keys(c)) if (!(k in DEFAULTS)) e.push(`unknown key ${k} (allowed: ${Object.keys(DEFAULTS).join(', ')})`);
  if (typeof c.root !== 'string' || !c.root) e.push('root must be a non-empty string');
  if (typeof c.engine !== 'string' || !SEGMENT.test(c.engine)) e.push('engine must be a directory name (letters, digits, - _)');
  segmentList(c.catalogs, 'catalogs', e);
  segmentList(c.kindOrder, 'kindOrder', e);
  if (!Array.isArray(c.productionEnvironments) || !c.productionEnvironments.every((s) => typeof s === 'string' && SEGMENT.test(s))) e.push('productionEnvironments must be an array of environment names');
  if (!isObj(c.forbidden)) e.push('forbidden must be an object of kind -> regex strings');
  else {
    for (const [kind, list] of Object.entries(c.forbidden)) {
      if (Array.isArray(c.kindOrder) && !c.kindOrder.includes(kind)) e.push(`forbidden.${kind}: kind is not in kindOrder`);
      if (!Array.isArray(list) || !list.every((s) => typeof s === 'string')) { e.push(`forbidden.${kind} must be an array of regex strings`); continue; }
      for (const src of list) {
        try { new RegExp(src, 'i'); } catch (err) { e.push(`forbidden.${kind}: bad regex ${JSON.stringify(src)}: ${err.message}`); }
      }
    }
  }
  if (typeof c.ledgerTable !== 'string' || !TABLE.test(c.ledgerTable)) e.push('ledgerTable must be a plain table name (letters, digits, _; not starting with a digit)');
  if (!isObj(c.engineOptions)) e.push('engineOptions must be an object');
  return e;
}

/** Merge user values over defaults and validate. Throws one error listing every problem. */
export function resolveConfig(raw, { file = 'config', baseDir = process.cwd() } = {}) {
  if (!isObj(raw)) throw new Error(`${file}: config must be a JSON object`);
  const config = { ...structuredClone(DEFAULTS), ...raw };
  const errors = validateConfig(config);
  if (errors.length) throw new Error(`${file}: invalid config:\n- ${errors.join('\n- ')}`);
  return { ...config, root: resolve(baseDir, config.root) };
}

/** Read and validate a config file. `root` is resolved relative to the file's directory. */
export function loadConfig(file = DEFAULT_CONFIG_FILE) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { throw new Error(`cannot read config ${file}: ${err.message}`); }
  let raw;
  try { raw = JSON.parse(text); } catch (err) { throw new Error(`${file}: not valid JSON: ${err.message}`); }
  return resolveConfig(raw, { file, baseDir: dirname(resolve(file)) });
}
