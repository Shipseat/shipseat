// Shared test setup: temp directory, in-memory providers, a logger that records lines.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { MemoryChangeReview, MemoryNotifier, MemorySourceControl, MemoryStatusStore, MemoryWorkTracker } from '@shipseat/hub/memory';
import { resolveConfig } from '../src/config.mjs';

export const WORKER = fileURLToPath(new URL('./fixtures/worker.mjs', import.meta.url));
export const PROVIDERS_MODULE = fileURLToPath(new URL('./fixtures/providers.mjs', import.meta.url));

/** A fresh world: config, providers, recorded log lines. `items` = titles of open items carrying the claim label. */
export async function makeWorld({ config = {}, items = ['Pack order 1042'], providers = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nt-test-'));
  const repoDir = join(dir, 'repo');
  mkdirSync(repoDir);
  const cfg = resolveConfig({
    windowStart: '', windowEnd: '',
    repoDir, lockFile: join(dir, 'run.lock'), stopFile: join(dir, 'STOP'),
    worker: { command: process.execPath, args: [WORKER], timeoutMs: 20000, env: ['NT_MODE'] },
    ...config,
  });
  const workTracker = new MemoryWorkTracker();
  for (const title of items) await workTracker.createItem({ title, labels: [cfg.claimLabel] });
  const sourceControl = new MemorySourceControl({ base: cfg.baseBranch });
  const changeReview = new MemoryChangeReview(sourceControl);
  const notifier = new MemoryNotifier();
  const statusStore = new MemoryStatusStore();
  const lines = [];
  const log = createLogger({ repo: 'test', component: 'night-train', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  return {
    dir, repoDir, config: cfg, lines, log, workTracker, sourceControl, changeReview, notifier, statusStore,
    providers: { workTracker, sourceControl, changeReview, notifier, statusStore, ...providers },
    lastRun: async () => (await statusStore.get(`${cfg.statusKey}/lastRun`))?.value,
  };
}

/** Worker config for the test worker, with overrides. */
export const worker = (over = {}) => ({ command: process.execPath, args: [WORKER], timeoutMs: 20000, env: ['NT_MODE'], ...over });
