import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { dashboardModel, render, renderFiles } from '../src/render.mjs';
import { collectLogger, workspace } from './helpers.mjs';

const topLevel = (yml, section) => {
  const m = new RegExp(`^${section}:\\n((?:[ \\t].*\\n|\\n)*)`, 'm').exec(yml);
  return m ? m[1] : null;
};
const service = (yml, name) => new RegExp(`^  ${name}:\\n((?: {4}.*\\n|\\n)*)`, 'm').exec(yml)[1];
const compose = (extra) => renderFiles(workspace(extra).config)['docker-compose.yml'];

test('render is deterministic and sorts the allow-list', () => {
  const { config } = workspace();
  assert.deepEqual(renderFiles(config), renderFiles(structuredClone(config)));
  assert.equal(renderFiles({ ...config, allowedEmails: ['b@example.com', 'a@example.com'] })['allowed-emails.txt'], 'a@example.com\nb@example.com\n');
});

test('compose has the three services, pinned images, named volumes and healthchecks', () => {
  const yml = compose();
  const services = topLevel(yml, 'services');
  for (const name of ['loki', 'grafana', 'oauth2-proxy']) assert.match(services, new RegExp(`^  ${name}:$`, 'm'));
  assert.equal((services.match(/^ {4}healthcheck:$/gm) ?? []).length, 3);
  assert.match(yml, /image: grafana\/loki:3\.2\.1/);
  assert.doesNotMatch(yml, /:latest/);
  assert.match(topLevel(yml, 'volumes'), /loki-data:[\s\S]*grafana-data:/);
  assert.match(yml, /loki-data:\/loki/);
  assert.match(yml, /grafana-data:\/var\/lib\/grafana/);
  assert.ok(!yml.includes('\t'), 'no tabs in YAML');
});

test('only the proxy is published to all interfaces; Loki and Grafana sit on the internal network', () => {
  const yml = compose();
  assert.deepEqual([...yml.matchAll(/^ {6}- "([^"]+:\d+)"$/gm)].map((m) => m[1]), ['127.0.0.1:3100:3100', '4180:4180']);
  assert.match(topLevel(yml, 'networks'), /backend:\n {4}internal: true/);
  const grafana = service(yml, 'grafana');
  assert.match(grafana, /networks:\n {6}- backend\n/);
  assert.doesNotMatch(grafana, /ports:/);
});

test('ports.loki null publishes only the proxy and keeps Loki internal', () => {
  const yml = compose({ ports: { proxy: 8080, loki: null } });
  assert.deepEqual([...yml.matchAll(/^ {6}- "([^"]+:\d+)"$/gm)].map((m) => m[1]), ['8080:4180']);
  assert.doesNotMatch(service(yml, 'loki'), /edge|ports:/);
});

test('compose carries no secret values, only variable references', () => {
  const yml = compose();
  assert.match(yml, /OAUTH2_PROXY_CLIENT_SECRET: \$\{OAUTH2_PROXY_CLIENT_SECRET:-\}/);
  assert.doesNotMatch(yml, /CLIENT_SECRET: [^$]/);
});

test('https public url turns the secure cookie on and sets the callback', () => {
  const yml = compose({ publicUrl: 'https://logs.example.com/' });
  assert.match(yml, /--cookie-secure=true/);
  assert.match(yml, /--redirect-url=https:\/\/logs\.example\.com\/oauth2\/callback/);
  assert.match(compose(), /--cookie-secure=false/);
});

test('loki config uses filesystem storage and retention from config', () => {
  const t = renderFiles(workspace({ retentionDays: 7 }).config)['loki-config.yml'];
  assert.match(t, /retention_period: 168h/);
  assert.match(t, /retention_enabled: true/);
  assert.match(t, /filesystem:/);
  assert.match(t, /reject_old_samples_max_age: 168h/);
});

test('grafana provisioning points the datasource at Loki and loads the dashboards folder', () => {
  const f = renderFiles(workspace().config);
  assert.match(f['grafana/provisioning/datasources/loki.yml'], /type: loki[\s\S]*url: http:\/\/loki:3100/);
  assert.match(f['grafana/provisioning/dashboards/shipseat.yml'], /path: \/var\/lib\/grafana\/dashboards/);
});

test('dashboard JSON parses, has the four panels and three variables, and queries contract fields', () => {
  const d = JSON.parse(renderFiles(workspace().config)['dashboards/shipseat-logs.json']);
  assert.deepEqual(d.templating.list.map((v) => v.name), ['repo', 'component', 'level']);
  assert.deepEqual(d.panels.map((p) => p.title), ['Events by level over time', 'Failures (*.fail) in the last 24h', 'Last event per repo/component', 'Runs by run id']);
  const exprs = d.panels.map((p) => p.targets[0].expr);
  for (const e of exprs) {
    assert.match(e, /\| json/);
    for (const v of ['$repo', '$component', '$level']) assert.ok(e.includes(v), `${v} in ${e}`);
  }
  assert.match(exprs[0], /by \(level\)/);
  assert.ok(exprs[1].includes('event =~ ".+\\\\.fail"'), exprs[1]);
  assert.match(exprs[1], /\[24h\]/);
  assert.match(exprs[2], /\.event/);
  assert.match(exprs[3], /runId/);
  assert.equal(d.panels[3].type, 'table');
});

test('dashboardModel is plain data that round-trips through JSON', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(dashboardModel())), dashboardModel());
});

test('render writes files, and a second run changes nothing and says so', async () => {
  const { config } = workspace();
  const first = await render({ config, log: collectLogger().log });
  assert.equal(first.written.length, 6);
  const compose = join(config.outDir, 'docker-compose.yml');
  utimesSync(compose, new Date(1e12), new Date(1e12));
  const b = collectLogger();
  const second = await render({ config, log: b.log });
  assert.deepEqual(second.written, []);
  assert.equal(second.unchanged.length, 6);
  assert.ok(b.events().includes('render.unchanged'));
  assert.equal(statSync(compose).mtimeMs, 1e12, 'file untouched');
  assert.equal(readFileSync(join(config.outDir, 'allowed-emails.txt'), 'utf8'), 'owner@example.com\n');
});

test('render rewrites only the files that changed', async () => {
  const { config } = workspace();
  await render({ config, log: collectLogger().log });
  assert.deepEqual((await render({ config: { ...config, retentionDays: 3 }, log: collectLogger().log })).written, ['loki-config.yml']);
});
