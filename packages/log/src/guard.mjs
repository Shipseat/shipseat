// Test helper: find source that writes to the console or stdout/stderr directly.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const BANNED = /\bconsole\.(log|info|warn|error|debug|trace)\s*\(|process\.(stdout|stderr)\.write\s*\(/;

/** Returns [{file, line, text}] for every direct output call under dir. `allow` = path suffixes to skip. */
export function findDirectOutput(dir, { allow = [], exts = ['.mjs', '.js'] } = {}) {
  const hits = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!exts.includes(extname(p)) || allow.some((a) => p.replaceAll('\\', '/').endsWith(a))) continue;
      readFileSync(p, 'utf8').split('\n').forEach((text, i) => {
        if (BANNED.test(text) && !text.includes('log-guard-ok')) hits.push({ file: p, line: i + 1, text: text.trim() });
      });
    }
  };
  walk(dir);
  return hits;
}
