// `check`: lint the migration files only. No database. Reports every violation with file and line.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseHeader, scanCatalog } from './files.mjs';

/**
 * Check every configured catalog.
 * Returns [{catalog, file, line, message}]; empty = clean.
 */
export function checkFiles(config) {
  const out = [];
  const forbidden = Object.fromEntries(Object.entries(config.forbidden).map(([k, list]) => [k, list.map((s) => ({ src: s, re: new RegExp(s, 'i') }))]));
  if (!existsSync(join(config.root, config.engine))) {
    return [{ catalog: '-', file: join(config.root, config.engine), line: 1, message: 'engine directory not found (check root and engine in the config)' }];
  }
  for (const catalog of config.catalogs) {
    const add = (file, line, message) => out.push({ catalog, file, line, message });
    const scan = scanCatalog(config, catalog);
    if (!scan.exists) { add(scan.dir, 1, `catalog directory not found for catalog ${catalog}`); continue; }
    for (const p of scan.problems) add(p.file, 1, p.message);

    const byKind = new Map();
    for (const f of scan.files) byKind.set(f.kind, [...(byKind.get(f.kind) ?? []), f]);
    for (const [kind, files] of byKind) {
      const seen = new Map();
      for (const f of files) {
        if (seen.has(f.number)) add(f.path, 1, `number ${f.number} is also used by ${seen.get(f.number).name}`);
        else seen.set(f.number, f);
      }
      const max = Math.max(...seen.keys());
      for (let n = 1; n <= max; n++) if (!seen.has(n)) add(join(scan.dir, kind), 1, `numbering gap: no file number ${n} (numbers must run 1..${max} without gaps)`);
    }

    for (const f of scan.files) {
      if (!f.sql.trim()) { add(f.path, 1, 'file is empty'); continue; }
      for (const e of parseHeader(f.sql).errors) add(f.path, e.line, e.message);
      const lines = f.sql.split(/(?<=\n)/);
      const crlf = lines.findIndex((l) => l.endsWith('\r\n'));
      const lf = lines.findIndex((l) => l.endsWith('\n') && !l.endsWith('\r\n'));
      if (crlf >= 0 && lf >= 0) add(f.path, Math.max(crlf, lf) + 1, `mixed line endings (CRLF at line ${crlf + 1}, LF at line ${lf + 1})`);
      for (const { src, re } of forbidden[f.kind] ?? []) {
        lines.forEach((text, i) => {
          if (!text.trimStart().startsWith('--') && re.test(text)) add(f.path, i + 1, `forbidden statement in ${f.kind} (pattern ${src})`);
        });
      }
    }
  }
  return out;
}
