import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHttpDriver } from '../src/drivers/http.mjs';
import { makeConfig } from './helpers.mjs';

let server;
let port;
let hits;

before(async () => {
  server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const json = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const path = req.url.split('?')[0];
      if (path === '/echo') return json(200, { method: req.method, url: req.url, auth: req.headers.authorization ?? null, cookie: req.headers.cookie ?? null, type: req.headers['content-type'] ?? null, body });
      if (path === '/login') return json(200, { ok: true }, { 'set-cookie': ['sid=cookie-value-123; Path=/; HttpOnly'] });
      if (path === '/logout') return json(200, { ok: true }, { 'set-cookie': ['sid=; Max-Age=0'] });
      if (path === '/same') { res.writeHead(302, { location: '/echo?from=same' }); return res.end(); }
      if (path === '/post-redirect') { res.writeHead(303, { location: '/echo' }); return res.end(); }
      if (path === '/other') { res.writeHead(302, { location: `http://localhost:${port}/echo` }); return res.end(); }
      if (path === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
      if (path === '/text') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('plain words'); }
      if (path === '/badjson') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{oops'); }
      if (path === '/slow') return setTimeout(() => json(200, {}), 500);
      return json(404, { error: 'not_found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(() => { server.closeAllConnections(); server.close(); });

const setupDriver = async (overrides = {}, env = { SHOP_TOKEN: 'secret-token-value' }) => {
  const config = makeConfig({ baseUrl: `http://127.0.0.1:${port}`, allowedHosts: ['127.0.0.1'], tokenEnv: 'SHOP_TOKEN', ...overrides });
  const driver = createHttpDriver(config, { env });
  const ctx = { secrets: [], vars: {} };
  hits = [];
  await driver.setup(ctx);
  const call = (args, name = 'request') => driver.call({ id: 's', action: { name, args } }, ctx);
  return { driver, ctx, call };
};

test('GET parses JSON and returns lower-case headers', async () => {
  const { call } = await setupDriver();
  const r = await call({ path: '/echo', query: { a: 1, b: 'x y' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/json');
  assert.equal(r.body.url, '/echo?a=1&b=x+y');
});

test('bearer token comes from the named env var and auth:false omits it', async () => {
  const { call, ctx } = await setupDriver();
  assert.equal((await call({ path: '/echo' })).body.auth, 'Bearer secret-token-value');
  assert.equal((await call({ path: '/echo', auth: false })).body.auth, null);
  assert.equal((await call({ path: '/echo', headers: { Authorization: 'Custom x' } })).body.auth, 'Custom x');
  assert.ok(ctx.secrets.includes('secret-token-value'));
});

test('setup fails naming the env var when the token is missing', async () => {
  const config = makeConfig({ baseUrl: `http://127.0.0.1:${port}`, allowedHosts: ['127.0.0.1'], tokenEnv: 'SHOP_TOKEN' });
  assert.throws(() => createHttpDriver(config, { env: {} }).setup({ secrets: [] }), /environment variable SHOP_TOKEN .* is not set/);
});

test('without tokenEnv no Authorization header is sent', async () => {
  const { call } = await setupDriver({ tokenEnv: null });
  assert.equal((await call({ path: '/echo' })).body.auth, null);
});

test('JSON bodies get a content type, string bodies are sent as given', async () => {
  const { call } = await setupDriver();
  const j = await call({ method: 'post', path: '/echo', body: { a: 1 } });
  assert.equal(j.body.method, 'POST');
  assert.equal(j.body.type, 'application/json');
  assert.equal(j.body.body, '{"a":1}');
  const s = await call({ method: 'POST', path: '/echo', body: 'raw text', headers: { 'content-type': 'text/plain' } });
  assert.equal(s.body.body, 'raw text');
  assert.equal(s.body.type, 'text/plain');
});

test('non-JSON and malformed JSON bodies come back as text', async () => {
  const { call } = await setupDriver();
  assert.equal((await call({ path: '/text' })).body, 'plain words');
  assert.equal((await call({ path: '/badjson' })).body, '{oops');
});

test('cookies persist within a context, are redacted as secrets, and Max-Age=0 clears them', async () => {
  const { call, ctx } = await setupDriver();
  await call({ path: '/login' });
  assert.equal((await call({ path: '/echo' })).body.cookie, 'sid=cookie-value-123');
  assert.ok(ctx.secrets.includes('cookie-value-123'));
  await call({ path: '/logout' });
  assert.equal((await call({ path: '/echo' })).body.cookie, null);
  const fresh = await setupDriver();
  assert.equal((await fresh.call({ path: '/echo' })).body.cookie, null);
});

test('a URL whose host is not allowed is refused before anything is sent', async () => {
  const { call } = await setupDriver();
  await assert.rejects(call({ path: 'https://shop.example.com/orders' }), /host shop\.example\.com is not in allowedHosts; refusing to send https:\/\/shop\.example\.com\/orders/);
  await assert.rejects(call({ path: '//evil.example.net/x' }), /host evil\.example\.net is not in allowedHosts/);
  assert.deepEqual(hits, []);
});

test('a redirect to another host is refused, even an allowed one', async () => {
  const { call } = await setupDriver({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await assert.rejects(call({ path: '/other' }), new RegExp(`redirect from 127\\.0\\.0\\.1:${port} to localhost:${port} refused`));
  assert.deepEqual(hits, ['GET /other']);
});

test('a redirect on the same host is followed, a 303 turns POST into GET', async () => {
  const { call } = await setupDriver();
  const r = await call({ path: '/same' });
  assert.equal(r.status, 200);
  assert.equal(r.body.url, '/echo?from=same');
  const p = await call({ method: 'POST', path: '/post-redirect', body: { a: 1 } });
  assert.equal(p.body.method, 'GET');
  assert.equal(p.body.body, '');
});

test('redirect "manual" returns the 3xx so a scene can assert on it', async () => {
  const { call } = await setupDriver();
  const r = await call({ path: '/other', redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, `http://localhost:${port}/echo`);
});

test('a redirect loop stops after five hops', async () => {
  const { call } = await setupDriver();
  await assert.rejects(call({ path: '/loop' }), /more than 5 redirects/);
});

test('bad actions and bad args name the problem', async () => {
  const { call } = await setupDriver();
  await assert.rejects(call({ path: '/x' }, 'click'), /http driver has no action click/);
  await assert.rejects(call({}), /request needs args\.path/);
});

test('a connection failure names the method and URL', async () => {
  const { call } = await setupDriver({ baseUrl: 'http://127.0.0.1:1' });
  await assert.rejects(call({ path: '/orders' }), /GET http:\/\/127\.0\.0\.1:1\/orders failed/);
});

test('the abort signal cancels a request', async () => {
  const { call, ctx } = await setupDriver();
  ctx.signal = AbortSignal.timeout(50);
  await assert.rejects(call({ path: '/slow' }), (err) => err.name === 'TimeoutError' || err.name === 'AbortError');
});
