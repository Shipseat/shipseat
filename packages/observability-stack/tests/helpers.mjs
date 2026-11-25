// Test helpers: a fake Loki on a local port, a temp workspace, a collecting logger.
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';

export function collectLogger() {
  const lines = [];
  const log = createLogger({ repo: 'test', component: 'observability-stack', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  return { log, lines, events: () => lines.map((l) => l.event) };
}

export function workspace(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'obs-test-'));
  mkdirSync(join(dir, 'logs'));
  const config = {
    outDir: join(dir, 'out'), logDir: join(dir, 'logs'), stateFile: join(dir, 'state.json'), dir,
    allowedEmails: ['owner@example.com'], batchSize: 500, pollSeconds: 1, retentionDays: 30,
    lokiUrl: 'http://127.0.0.1:1', publicUrl: 'http://localhost:4180', ports: { proxy: 4180, loki: 3100 },
    images: { loki: 'grafana/loki:3.2.1', grafana: 'grafana/grafana:11.3.0', oauth2Proxy: 'quay.io/oauth2-proxy/oauth2-proxy:v7.7.1' },
    ...extra,
  };
  return { dir, config, logFile: (name) => join(dir, 'logs', name) };
}

export const contractLine = (over = {}) => ({ protocol: 1, ts: '2026-01-02T03:04:05.678Z', level: 'info', repo: 'shop', component: 'orders', runId: 'run-1', event: 'order.place.ok', message: 'order placed', ...over });
export const jsonl = (...lines) => lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n';
export const write = (file, text) => writeFileSync(file, text);

/** Fake Loki. statuses: queue of HTTP statuses for upcoming pushes (default 204). readyAfter: /ready answers 503 this many times first. */
export async function fakeLoki({ statuses = [], readyAfter = 0 } = {}) {
  const pushes = [];
  const stored = [];
  let readyCalls = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (url.pathname === '/ready') { readyCalls += 1; res.writeHead(readyCalls > readyAfter ? 200 : 503).end(); return; }
      if (url.pathname === '/loki/api/v1/push') {
        const status = statuses.shift() ?? 204;
        pushes.push({ status, body: JSON.parse(body) });
        if (status === 204) for (const s of JSON.parse(body).streams) for (const v of s.values) stored.push({ labels: s.stream, line: v[1] });
        res.writeHead(status).end(status === 204 ? '' : 'busy');
        return;
      }
      if (url.pathname === '/loki/api/v1/query_range') {
        const needle = /\|= "([^"]+)"/.exec(url.searchParams.get('query'))?.[1];
        const hits = stored.filter((e) => e.line.includes(needle)).map((e) => ['1', e.line]);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: { result: hits.length ? [{ values: hits }] : [] } }));
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    pushes,
    stored,
    lines: () => pushes.filter((p) => p.status === 204).flatMap((p) => p.body.streams.flatMap((s) => s.values.map((v) => v[1]))),
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}
