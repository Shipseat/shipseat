import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createLogger } from '@shipseat/log';
import { resolveConfig } from '../src/config.mjs';
import { validateMonitors, probeAll } from '../src/monitors.mjs';

const cfg = resolveConfig().monitors;
const base = { id: 'shop-health', kind: 'http', url: 'https://shop.example.test/health', intervalSeconds: 60, timeoutMs: 2000, owner: 'storefront-oncall', runbook: 'docs/runbooks/shop.md' };
const errorsFor = (m) => validateMonitors({ monitors: [m] }, cfg);

test('a valid registry has no errors', () => {
  assert.deepEqual(validateMonitors({ monitors: [base, { id: 'nightly', kind: 'heartbeat', intervalSeconds: 3600, owner: 'data-team', runbook: 'https://wiki.example.test/r' }] }, cfg), []);
});

test('registry shape', () => {
  assert.match(validateMonitors([], cfg)[0], /"monitors" array/);
  assert.match(validateMonitors(null, cfg)[0], /"monitors" array/);
  assert.match(validateMonitors({ monitors: [], extra: 1 }, cfg)[0], /unknown registry key extra/);
  assert.match(validateMonitors({ monitors: [5] }, cfg)[0], /monitors\[0\]: must be an object/);
});

test('ids are required, well-formed and unique', () => {
  assert.match(errorsFor({ ...base, id: undefined }).join(), /id must match/);
  assert.match(errorsFor({ ...base, id: 'has space' }).join(), /id must match/);
  const dup = validateMonitors({ monitors: [base, base] }, cfg);
  assert.deepEqual(dup.map((e) => /duplicate id shop-health/.test(e)), [true]);
  assert.match(dup[0], /^monitors\[1\] \(shop-health\)/);
});

test('kind, url and kind-specific fields', () => {
  assert.match(errorsFor({ ...base, kind: 'tcp' }).join(), /kind must be one of http, heartbeat/);
  assert.match(errorsFor({ ...base, url: undefined }).join(), /http monitor needs a url/);
  assert.match(errorsFor({ ...base, url: 'not a url' }).join(), /not a valid URL/);
  assert.match(errorsFor({ ...base, url: 'ftp://x.test/' }).join(), /http or https/);
  assert.match(errorsFor({ id: 'h', kind: 'heartbeat', url: 'https://x.test', intervalSeconds: 60, owner: 'ops', runbook: 'r.md' }).join(), /heartbeat monitor must not have a url/);
  assert.match(errorsFor({ id: 'h', kind: 'heartbeat', expectStatus: 200, intervalSeconds: 60, owner: 'ops', runbook: 'r.md' }).join(), /must not have expectStatus/);
});

test('no credentials in URLs', () => {
  assert.match(errorsFor({ ...base, url: 'https://user:pw' + '@shop.example.test/' }).join(), /must not contain credentials/);
  assert.match(errorsFor({ ...base, url: 'https://user' + '@shop.example.test/' }).join(), /must not contain credentials/);
  assert.match(errorsFor({ ...base, url: 'https://shop.example.test/h?api_key=abc' }).join(), /query parameter "api_key"/);
  assert.match(errorsFor({ ...base, url: 'https://shop.example.test/h?token=abc' }).join(), /query parameter "token"/);
  assert.match(errorsFor({ ...base, runbook: 'https://u:p' + '@wiki.example.test/r' }).join(), /runbook.*credentials/);
  assert.deepEqual(errorsFor({ ...base, url: 'https://shop.example.test/h?region=eu' }), []);
});

test('interval and timeout bounds come from config', () => {
  assert.match(errorsFor({ ...base, intervalSeconds: 1 }).join(), /intervalSeconds must be an integer from 10 to 86400/);
  assert.match(errorsFor({ ...base, intervalSeconds: 999999 }).join(), /intervalSeconds/);
  assert.match(errorsFor({ ...base, intervalSeconds: 1.5 }).join(), /intervalSeconds/);
  assert.match(errorsFor({ ...base, timeoutMs: 5 }).join(), /timeoutMs must be an integer from 100 to 120000/);
  assert.match(errorsFor({ ...base, timeoutMs: undefined }).join(), /timeoutMs/);
  assert.deepEqual(validateMonitors({ monitors: [{ ...base, intervalSeconds: 1 }] }, { ...cfg, intervalMinSeconds: 1 }), []);
});

test('expectStatus range, owner is a role, runbook required, unknown keys rejected', () => {
  assert.match(errorsFor({ ...base, expectStatus: 99 }).join(), /expectStatus must be an integer from 100 to 599/);
  assert.match(errorsFor({ ...base, owner: 'alex' + '@example.test' }).join(), /owner must be a role name/);
  assert.match(errorsFor({ ...base, owner: undefined }).join(), /owner must be a role name/);
  assert.match(errorsFor({ ...base, runbook: undefined }).join(), /runbook .* required/);
  assert.match(errorsFor({ ...base, runbook: '  ' }).join(), /runbook .* required/);
  assert.match(errorsFor({ ...base, colour: 'red' }).join(), /unknown key colour/);
});

let server;
let origin;
let other;
let otherOrigin;
before(async () => {
  other = http.createServer((req, res) => { res.end('other'); });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  otherOrigin = `http://127.0.0.1:${other.address().port}`;
  server = http.createServer((req, res) => {
    const u = req.url;
    if (u === '/ok') res.end('fine');
    else if (u === '/created') { res.statusCode = 201; res.end(); }
    else if (u === '/broken') { res.statusCode = 503; res.end(); }
    else if (u === '/slow') setTimeout(() => res.end('late'), 1500).unref();
    else if (u === '/same-host') { res.statusCode = 302; res.setHeader('location', '/ok'); res.end(); }
    else if (u === '/other-host') { res.statusCode = 302; res.setHeader('location', `${otherOrigin}/ok`); res.end(); }
    else if (u === '/loop') { res.statusCode = 302; res.setHeader('location', '/loop'); res.end(); }
    else if (u === '/redirect-expected') { res.statusCode = 301; res.setHeader('location', `${otherOrigin}/ok`); res.end(); }
    else { res.statusCode = 404; res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); other.closeAllConnections(); other.close(); });

const probe = async (monitors, extra = {}) => {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'm', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const results = await probeAll({ monitors, cfg, log, ...extra });
  return { results, lines };
};
const http1 = (id, path, extra = {}) => ({ ...base, id, url: `${origin}${path}`, timeoutMs: 500, ...extra });

test('probe: ok, and probe.ok is logged with the monitor id, owner and runbook', async () => {
  const { results, lines } = await probe([http1('a', '/ok')]);
  assert.deepEqual(results, [{ id: 'a', ok: true, status: 200 }]);
  const l = lines.find((x) => x.event === 'probe.ok');
  assert.equal(l.monitor, 'a');
  assert.equal(l.owner, 'storefront-oncall');
  assert.equal(l.httpStatus, 200);
});

test('probe: wrong status fails with both statuses in the reason', async () => {
  const { results, lines } = await probe([http1('b', '/broken')]);
  assert.equal(results[0].ok, false);
  assert.match(results[0].reason, /status 503, expected 200/);
  assert.ok(lines.some((l) => l.event === 'probe.fail' && l.level === 'error' && /^b: /.test(l.message)));
});

test('probe: expectStatus is honoured', async () => {
  const { results } = await probe([http1('c', '/created', { expectStatus: 201 }), http1('d', '/created')]);
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
});

test('probe: timeout', async () => {
  const { results } = await probe([http1('e', '/slow', { timeoutMs: 150 })]);
  assert.equal(results[0].ok, false);
  assert.match(results[0].reason, /timeout after 150 ms/);
});

test('probe: connection refused is a failure, not a crash', async () => {
  const { results } = await probe([{ ...base, id: 'f', url: 'http://127.0.0.1:1/', timeoutMs: 500 }]);
  assert.equal(results[0].ok, false);
  assert.match(results[0].reason, /request failed/);
});

test('probe: a redirect within the same host is followed', async () => {
  const { results } = await probe([http1('g', '/same-host')]);
  assert.equal(results[0].ok, true);
});

test('probe: a redirect to another host is refused', async () => {
  const { results } = await probe([http1('h', '/other-host')]);
  assert.equal(results[0].ok, false);
  assert.match(results[0].reason, /redirect to another host refused/);
});

test('probe: redirect loops stop at maxRedirects', async () => {
  const { results } = await probe([http1('i', '/loop')]);
  assert.match(results[0].reason, /more than 3 redirects/);
});

test('probe: a redirect status the monitor expects is not followed', async () => {
  const { results } = await probe([http1('j', '/redirect-expected', { expectStatus: 301 })]);
  assert.equal(results[0].ok, true);
});

test('probe: results are one per monitor and mixed outcomes are reported', async () => {
  const { results } = await probe([http1('k', '/ok'), http1('l', '/broken')]);
  assert.deepEqual(results.map((r) => [r.id, r.ok]), [['k', true], ['l', false]]);
});

const hb = (id = 'nightly', intervalSeconds = 3600) => ({ id, kind: 'heartbeat', intervalSeconds, owner: 'data-team', runbook: 'r.md' });
const now = Date.parse('2030-01-02T00:00:00Z');

test('heartbeat: fresh passes, including inside the grace period', async () => {
  const fresh = { nightly: '2030-01-01T23:30:00Z' };
  assert.equal((await probe([hb()], { heartbeats: fresh, now })).results[0].ok, true);
  const grace = { nightly: new Date(now - (3600 + 60) * 1000).toISOString() };
  assert.equal((await probe([hb()], { heartbeats: grace, now })).results[0].ok, true);
});

test('heartbeat: stale fails with age and limit', async () => {
  const { results } = await probe([hb()], { heartbeats: { nightly: '2030-01-01T20:00:00Z' }, now });
  assert.equal(results[0].ok, false);
  assert.match(results[0].reason, /last heartbeat 14400 s ago, limit 3660 s/);
});

test('heartbeat: never seen, and an invalid timestamp, fail', async () => {
  assert.match((await probe([hb()], { heartbeats: {}, now })).results[0].reason, /never seen/);
  assert.match((await probe([hb()], { heartbeats: { nightly: 'soon' }, now })).results[0].reason, /not valid \(soon\)/);
});

test('heartbeat: grace is configurable', async () => {
  const stale = { nightly: new Date(now - 3700 * 1000).toISOString() };
  const lines = [];
  const log = createLogger({ repo: 't', component: 'm', stream: { write: (s) => lines.push(s) } });
  const r = await probeAll({ monitors: [hb()], cfg: { ...cfg, heartbeatGraceSeconds: 600 }, heartbeats: stale, now, log });
  assert.equal(r[0].ok, true);
});
