import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { main } from '@shipseat/hub/cli';
import { walk, memoryProviders } from '../src/walk.mjs';

test('walk completes with in-memory providers', async () => {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'w', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const providers = memoryProviders();
  assert.deepEqual(await walk({ log, providers }), { itemId: '1', merged: true });
  assert.equal((await providers.tracker.getItem('1')).state, 'delivered');
  assert.equal(providers.notifier.sent.length, 1);
  assert.ok(lines.some((l) => l.event === 'item.claim.contested' && /ok=false/.test(l.message)));
});

test('the CLI runs the walk end to end and status is green', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ref-'));
  const config = join(tmp, 'shipseat.config.json');
  writeFileSync(config, JSON.stringify({ protocol: 1, org: 'o', repo: 'reference', logDir: 'logs', plugins: [fileURLToPath(new URL('..', import.meta.url))] }));
  const out = []; const stream = { write: (s) => out.push(JSON.parse(s)) };
  assert.equal(await main(['--config', config, 'doctor'], { stream }), 0);
  assert.equal(await main(['--config', config, 'run', 'reference', 'walk'], { stream }), 0);
  assert.equal(await main(['--config', config, 'status'], { stream }), 0);
  const rows = out.filter((l) => l.event === 'status.row').map((l) => l.message);
  assert.ok(rows.includes('reference/reference.walk'), rows.join());
});
