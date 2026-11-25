// Example providers module for `apply --providers`. State survives between commands in a JSON file
// (RUNNER_POOL_STATE, default ./runner-pool-state.json); the machines themselves are in-memory and do not.
// A real module returns your compute adapter and your own demand source instead.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { MemoryCompute, MemoryNotifier } from '@shipseat/hub/memory';
import { ProviderError } from '@shipseat/hub';

class FileStatusStore {
  constructor(file) { this.file = file; }
  #read() { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {}; }
  async get(key) { return this.#read()[key] ?? null; }
  async put(key, value, { expectedVersion } = {}) {
    const all = this.#read();
    const cur = all[key]?.version ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== cur) throw new ProviderError('stale', `version ${cur}, expected ${expectedVersion}`);
    all[key] = { value, version: cur + 1 };
    writeFileSync(this.file, JSON.stringify(all, null, 2));
    return { version: cur + 1 };
  }
  async list(prefix = '') { return { items: Object.keys(this.#read()).filter((k) => k.startsWith(prefix)).sort(), nextCursor: null }; }
}

export function createProviders() {
  return {
    compute: new MemoryCompute(),
    notifier: new MemoryNotifier(),
    statusStore: new FileStatusStore(process.env.RUNNER_POOL_STATE ?? 'runner-pool-state.json'),
  };
}
