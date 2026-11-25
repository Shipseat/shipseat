// `init`: write a starter config, one sample scene and a coverage map for the example shop.
// Rerunnable: files that exist are left alone.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_CONFIG_FILE } from './config.mjs';

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

const STARTER = {
  [DEFAULT_CONFIG_FILE]: json({
    baseUrl: 'http://127.0.0.1:3000',
    allowedHosts: ['127.0.0.1', 'localhost'],
    tokenEnv: 'SHOP_TOKEN',
    scenesDir: 'scenes',
    coverageFile: 'coverage.json',
    resultsFile: 'e2e-results.json',
  }),
  'scenes/list-products.scene.json': json({
    id: 'list-products',
    title: 'The product list is public and has priced items',
    covers: ['products.list'],
    tags: ['smoke'],
    steps: [{
      id: 'list',
      action: { name: 'request', args: { method: 'GET', path: '/products', auth: false } },
      expect: [
        { path: 'status', op: 'equals', value: 200 },
        { path: 'headers.content-type', op: 'contains', value: 'json' },
        { path: 'body.items[0].priceCents', op: 'gt', value: 0 },
      ],
    }],
  }),
  'coverage.json': json({
    features: [
      { id: 'products.list', title: 'List products', area: 'products' },
      { id: 'products.detail', title: 'Show one product', area: 'products' },
      { id: 'orders.create', title: 'Create an order', area: 'orders' },
    ],
  }),
};

/**
 * Write the starter files under dir. Returns { created, kept } (absolute paths).
 * With dryRun nothing is written; `created` lists what would be.
 */
export function initProject({ dir, dryRun = false, log }) {
  const created = [];
  const kept = [];
  for (const [name, content] of Object.entries(STARTER)) {
    const file = join(dir, name);
    if (existsSync(file)) { kept.push(file); log.info('e2e-demo.init.kept', `${file} exists, left unchanged`); continue; }
    if (!dryRun) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    created.push(file);
    log.info(dryRun ? 'e2e-demo.init.plan' : 'e2e-demo.init.created', `${dryRun ? 'would write' : 'wrote'} ${file}`);
  }
  if (!created.length) log.info('e2e-demo.init.unchanged', 'nothing to do: every starter file already exists');
  return { created, kept };
}
