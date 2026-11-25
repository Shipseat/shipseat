#!/usr/bin/env node
// Docs link graph: every tracked .md file is a node, every relative link (or [[wikilink]]) an edge.
// Fails on broken links and on orphans: docs that README.md cannot reach by following links.
// Run: npm run docs:check. `--json` prints the whole graph, for an LLM contradiction audit.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Files that GitHub or code reads directly; nothing has to link to them.
const EXEMPT = /^\.github\/|\/prompts\/|\/skill\/SKILL\.md$/;
const LINK = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g;
const blank = (s) => s.replace(/[^\n]/g, ' '); // keeps offsets and line numbers
const posix = (p) => normalize(p).replaceAll('\\', '/');

/** Build the graph for `files` (repo-relative, forward slashes) under `root`. */
export function docsGraph(root, files) {
  const set = new Set(files);
  const byName = new Map(files.map((f) => [basename(f, '.md').toLowerCase(), f]));
  const edges = [];
  const broken = [];
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8').replace(/```[\s\S]*?```|`[^`\n]*`/g, blank);
    for (const m of text.matchAll(LINK)) {
      const line = text.slice(0, m.index).split('\n').length;
      if (m[2] !== undefined) {
        const to = byName.get(m[2].trim().toLowerCase());
        if (to) edges.push([file, to]); else broken.push({ file, line, link: `[[${m[2]}]]` });
        continue;
      }
      if (/^[a-z][a-z0-9+.-]*:/i.test(m[1]) || m[1].startsWith('#')) continue; // external or same-page anchor
      const path = decodeURI(m[1].split('#')[0]);
      const rel = posix(path.startsWith('/') ? path.slice(1) : join(dirname(file), path));
      if (rel.startsWith('..') || !existsSync(join(root, rel))) { broken.push({ file, line, link: m[1] }); continue; }
      const to = set.has(rel) ? rel : `${rel.replace(/\/$/, '')}/README.md`;
      if (set.has(to)) edges.push([file, to]);
    }
  }
  const reached = new Set();
  const queue = set.has('README.md') ? ['README.md'] : [];
  while (queue.length) {
    const f = queue.shift();
    if (reached.has(f)) continue;
    reached.add(f);
    for (const [from, to] of edges) if (from === f) queue.push(to);
  }
  const orphans = files.filter((f) => !reached.has(f) && !EXEMPT.test(f));
  return { nodes: files, edges, broken, orphans };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const files = execFileSync('git', ['ls-files', '*.md'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const g = docsGraph(root, files);
  if (process.argv.includes('--json')) console.log(JSON.stringify(g, null, 2));
  for (const b of g.broken) console.error(`docs-graph: broken link ${b.file}:${b.line} -> ${b.link}`);
  for (const o of g.orphans) console.error(`docs-graph: orphan ${o} (no link path from README.md)`);
  console.error(`docs-graph: ${g.nodes.length} docs, ${g.edges.length} links, ${g.broken.length} broken, ${g.orphans.length} orphans`);
  process.exit(g.broken.length || g.orphans.length ? 1 : 0);
}
