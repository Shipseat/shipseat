// Migration files: name and header parsing, fingerprints, and scanning the directory layout.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const FILE_NAME = /^(\d{3,})_([A-Za-z0-9][A-Za-z0-9_-]*)\.sql$/;
const ENV_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** Normalise to LF, trim trailing whitespace on every line and at the end of the file. */
export function normalise(sql) {
  return sql.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/\s+$/, '');
}

/** sha256 hex of the normalised content. */
export function fingerprint(sql) {
  return createHash('sha256').update(normalise(sql)).digest('hex');
}

/**
 * Parse the optional `-- env:` header. Only blank lines and `--` comments before the first statement count.
 * Returns { env: null | { negate, names }, errors: [{line, message}] }.
 * `-- env: dev,test` allows only those; `-- env: !prod` (or `!a,!b`) allows all but those.
 */
export function parseHeader(sql) {
  const lines = sql.split(/\r\n|\r|\n/);
  const errors = [];
  let env = null;
  let i = 0;
  for (; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t && !t.startsWith('--')) break;
    const m = /^--\s*env\s*:(.*)$/i.exec(t);
    if (!m) continue;
    if (env) { errors.push({ line: i + 1, message: 'duplicate env header' }); continue; }
    const items = m[1].split(',').map((s) => s.trim());
    if (items.some((s) => !s)) { errors.push({ line: i + 1, message: 'env header has an empty name' }); continue; }
    const negs = items.filter((s) => s.startsWith('!'));
    if (negs.length && negs.length !== items.length) { errors.push({ line: i + 1, message: 'env header mixes allowed and !excluded names' }); continue; }
    const names = items.map((s) => s.replace(/^!/, ''));
    const badName = names.find((n) => !ENV_NAME.test(n));
    if (badName !== undefined) { errors.push({ line: i + 1, message: `env header has invalid name ${JSON.stringify(badName)}` }); continue; }
    env = { negate: negs.length > 0, names };
  }
  for (let j = i; j < lines.length; j++) {
    if (/^\s*--\s*env\s*:/i.test(lines[j])) errors.push({ line: j + 1, message: 'env header after the first statement is ignored; move it to the top of the file' });
  }
  return { env, errors };
}

/** Does the header allow this environment? A file without header runs everywhere. */
export function envAllows(header, envName) {
  if (!header) return true;
  const listed = header.names.includes(envName);
  return header.negate ? !listed : listed;
}

/**
 * List what is on disk for one catalog.
 * Returns { dir, exists, files: [{key, kind, number, name, path, sql}], problems: [{file, message}] }.
 * Files are ordered by kindOrder, then number. Anything that is not a migration is a problem.
 */
export function scanCatalog(config, catalog) {
  const dir = join(config.root, config.engine, catalog);
  const out = { dir, exists: existsSync(dir), files: [], problems: [] };
  if (!out.exists) return out;
  const known = new Set(config.kindOrder);
  for (const entry of readdirSync(dir).sort()) {
    const p = join(dir, entry);
    if (!statSync(p).isDirectory()) out.problems.push({ file: p, message: 'unexpected file; migrations belong in <kind>/NNN_description.sql' });
    else if (!known.has(entry)) out.problems.push({ file: p, message: `directory ${entry} is not in kindOrder (${config.kindOrder.join(', ')})` });
  }
  for (const kind of config.kindOrder) {
    const kdir = join(dir, kind);
    if (!existsSync(kdir) || !statSync(kdir).isDirectory()) continue;
    const found = [];
    for (const name of readdirSync(kdir).sort()) {
      const path = join(kdir, name);
      const m = FILE_NAME.exec(name);
      if (!m || !statSync(path).isFile()) { out.problems.push({ file: path, message: 'name must match NNN_description.sql (3+ digits, letters, digits, - _)' }); continue; }
      found.push({ key: `${kind}/${name}`, kind, number: Number(m[1]), name, path, sql: readFileSync(path, 'utf8') });
    }
    out.files.push(...found.sort((a, b) => a.number - b.number || a.name.localeCompare(b.name)));
  }
  return out;
}
