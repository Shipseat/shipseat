// Working example, no Docker needed: a fake Loki on a local port, a made-up shop writing logs,
// render into a temp dir, then ship twice (the second pass ships nothing).
// Run: node packages/observability-stack/examples/demo.mjs
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { loadConfig } from '../src/config.mjs';
import { render } from '../src/render.mjs';
import { shipOnce } from '../src/shipper.mjs';

const log = createLogger({ repo: 'demo-shop', component: 'observability-demo' });
const received = [];
const loki = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => { received.push(JSON.parse(body)); res.writeHead(204).end(); });
});
await new Promise((r) => loki.listen(0, '127.0.0.1', r));

const dir = mkdtempSync(join(tmpdir(), 'shipseat-obs-demo-'));
const shopLog = createLogger({ repo: 'demo-shop', component: 'orders', file: join(dir, 'logs', 'orders.jsonl'), stream: null });
await shopLog.action('order.place', async () => 'order-1001', { customer: 'customer-17' });
await shopLog.action('order.ship', async () => { throw new Error('carrier unavailable for order-1001'); }).catch(() => {});

writeFileSync(join(dir, 'observability.config.json'), JSON.stringify({ allowedEmails: ['owner@example.com'], lokiUrl: `http://127.0.0.1:${loki.address().port}` }));
const config = loadConfig(join(dir, 'observability.config.json'));
await render({ config, log });
const first = await shipOnce({ config, log });
const second = await shipOnce({ config, log });
log.info('demo.result', `first pass shipped ${first.shipped}, second pass shipped ${second.shipped}`, { first: first.shipped, second: second.shipped, streams: received.flatMap((b) => b.streams).length });
loki.close();
