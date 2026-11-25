// Shared test fixtures: in-memory providers, a spying compute, a collecting logger, a fixed clock.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@shipseat/log';
import { MemoryCompute, MemoryStatusStore, MemoryNotifier } from '@shipseat/hub/memory';
import { resolveConfig } from '../src/config.mjs';
import { loadState } from '../src/apply.mjs';

export const NOW = Date.parse('2030-01-01T12:00:00Z');
export const iso = (ms) => new Date(ms).toISOString();

export class SpyCompute extends MemoryCompute {
  calls = [];
  async provision(spec) { this.calls.push(['provision', spec.name]); return super.provision(spec); }
  async health(name) { this.calls.push(['health', name]); return super.health(name); }
  async destroy(name) { this.calls.push(['destroy', name]); return super.destroy(name); }
  count(op) { return this.calls.filter(([o]) => o === op).length; }
}

export const runner = (id, state = 'idle', idleSeconds = 0, ageSeconds = 1000) => ({ id, state, idleSeconds, ageSeconds });
export const demand = (queued = 0, runners = []) => ({ queued, running: runners.filter((r) => r.state === 'busy').length, idle: runners.filter((r) => r.state === 'idle').length, runners });

export function makeTmp() {
  const dir = mkdtempSync(join(tmpdir(), 'runner-pool-'));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A full set of in-memory providers, a resolved config (stop file in a temp dir that does not exist yet) and a collecting logger. */
export function harness(overrides = {}, tmpDir = makeTmp().dir) {
  const config = resolveConfig({ maxRunners: 6, stopFile: join(tmpDir, 'stop'), ...overrides });
  const lines = [];
  const log = createLogger({ repo: 't', component: 'rp', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  const h = { config, compute: new SpyCompute(), statusStore: new MemoryStatusStore(), notifier: new MemoryNotifier(), log, lines, clock: NOW, tmpDir };
  h.now = () => h.clock;
  h.state = async () => (await loadState(h.statusStore, config.stateKey)).state;
  h.events = () => lines.map((l) => l.event);
  return h;
}
