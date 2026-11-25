import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { docsGraph } from '../docs-graph.mjs';

function repo(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'docs-graph-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, files: Object.keys(files).filter((f) => f.endsWith('.md')) };
}

test('edges, broken links, orphans and exemptions', (t) => {
  const { root, files } = repo(t, {
    'README.md': '[a](docs/a.md#part) [[B]] [pkg](packages/p/) [web](https://x.y) [top](#top) ![img](missing.png)\n',
    'docs/a.md': 'line one\n[gone](./missing.md)\n[up](../README.md)\n',
    'docs/b.md': '`[not a link](nope.md)`\n```\n[also not](nope.md)\n```\n[[nobody]]\n',
    'packages/p/README.md': '[src](src/x.mjs)\n',
    'packages/p/src/x.mjs': '',
    'docs/lonely.md': 'no one links here\n',
    '.github/PULL_REQUEST_TEMPLATE.md': 'exempt\n',
    'packages/p/prompts/review.md': 'read by code\n',
  });
  const g = docsGraph(root, files);
  assert.deepEqual(g.edges.filter(([f]) => f === 'README.md').map(([, to]) => to), ['docs/a.md', 'docs/b.md', 'packages/p/README.md']);
  assert.deepEqual(g.broken, [
    { file: 'docs/a.md', line: 2, link: './missing.md' },
    { file: 'docs/b.md', line: 5, link: '[[nobody]]' },
  ]);
  assert.deepEqual(g.orphans, ['docs/lonely.md']);
});

test('a link that escapes the repo is broken', (t) => {
  const { root, files } = repo(t, { 'README.md': '[out](../outside.md)\n' });
  assert.equal(docsGraph(root, files).broken.length, 1);
});
