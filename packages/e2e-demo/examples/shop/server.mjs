// A tiny made-up shop API used by the example scenes: products (public), orders (bearer token).
// Standalone: SHOP_TOKEN=<token> node examples/shop/server.mjs   (PORT, default 3000)
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger } from '@shipseat/log';

const PRODUCTS = [
  { id: 'p-100', name: 'Tea', priceCents: 450 },
  { id: 'p-200', name: 'Mug', priceCents: 1200 },
  { id: 'p-300', name: 'Kettle', priceCents: 3900 },
];
const MAX_BODY = 64 * 1024;

function validateOrder(body) {
  const problems = [];
  if (!Array.isArray(body?.items) || !body.items.length) return ['items must be a non-empty list'];
  body.items.forEach((it, i) => {
    if (!PRODUCTS.some((p) => p.id === it?.productId)) problems.push(`items[${i}].productId is not a known product`);
    if (!Number.isInteger(it?.quantity) || it.quantity < 1 || it.quantity > 99) problems.push(`items[${i}].quantity must be an integer from 1 to 99`);
  });
  return problems;
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { throw Object.assign(new Error('body is not valid JSON'), { status: 400 }); }
}

/**
 * Start the shop on 127.0.0.1. port 0 picks a free port.
 * @returns {Promise<{url: string, close: () => Promise<void>}>}
 */
export function startShop({ port = 0, token }) {
  if (!token) throw new Error('startShop needs a token');
  const orders = new Map();
  let nextId = 1;

  const handle = async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const { pathname } = new URL(req.url, 'http://shop.local');
    const parts = pathname.split('/').filter(Boolean);
    try {
      if (parts[0] === 'products' && req.method === 'GET') {
        if (parts.length === 1) return send(200, { items: PRODUCTS });
        const product = PRODUCTS.find((p) => p.id === parts[1]);
        return product ? send(200, product) : send(404, { error: 'not_found' });
      }
      if (parts[0] === 'orders') {
        if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'unauthorized' });
        if (parts.length === 1 && req.method === 'POST') {
          const body = await readJson(req);
          const problems = validateOrder(body);
          if (problems.length) return send(422, { error: 'validation', details: problems });
          const totalCents = body.items.reduce((sum, it) => sum + PRODUCTS.find((p) => p.id === it.productId).priceCents * it.quantity, 0);
          const order = { id: `o-${nextId++}`, status: 'new', items: body.items, note: body.note ?? null, totalCents };
          orders.set(order.id, order);
          return send(201, order);
        }
        if (parts.length === 2 && req.method === 'GET') return orders.has(parts[1]) ? send(200, orders.get(parts[1])) : send(404, { error: 'not_found' });
        if (parts.length === 2 && req.method === 'DELETE') return orders.delete(parts[1]) ? send(204) : send(404, { error: 'not_found' });
      }
      return send(404, { error: 'not_found' });
    } catch (err) {
      return send(err.status ?? 500, { error: err.message });
    }
  };

  const server = createServer((req, res) => { handle(req, res); });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }),
    }));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const log = createLogger({ repo: process.env.SHIPSEAT_REPO ?? 'shipseat', component: 'e2e-demo-shop', file: process.env.SHIPSEAT_LOG_DIR && join(process.env.SHIPSEAT_LOG_DIR, 'e2e-demo-shop.jsonl') });
  if (!process.env.SHOP_TOKEN) { log.error('shop.token', 'environment variable SHOP_TOKEN is not set'); process.exit(1); }
  const shop = await startShop({ port: Number(process.env.PORT ?? 3000), token: process.env.SHOP_TOKEN });
  log.info('shop.listening', `shop listening on ${shop.url}`);
}
