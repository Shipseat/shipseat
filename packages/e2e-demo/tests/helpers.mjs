// Shared test helpers: a capturing logger, a config, a fake driver, scene builders, a temp project.
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { resolveConfig } from '../src/config.mjs';

export const EXAMPLE_DIR = fileURLToPath(new URL('../examples/shop', import.meta.url));

export const tempDir = () => mkdtempSync(join(tmpdir(), 'e2e-demo-test-'));

export function capture() {
  const lines = [];
  const log = createLogger({ repo: 't', component: 'e2e-demo', stream: { write: (s) => lines.push(JSON.parse(s)) } });
  return { log, lines };
}

export function makeConfig(overrides = {}, baseDir = tempDir()) {
  return resolveConfig({ resultsFile: 'out/results.json', ...overrides }, { baseDir });
}

/** A driver whose single action calls handler(args, ctx, step). */
export function fakeDriver(handler, extra = {}) {
  return { name: 'fake', call: async (step, ctx) => handler(step.action.args ?? {}, ctx, step), ...extra };
}

export const step = (id, args, expect, extra = {}) => ({ id, action: { name: 'x', args }, expect, ...extra });
export const scene = (id, steps, extra = {}) => ({ id, title: `scene ${id}`, steps, ...extra });
export const ok = (path = 'status', value = 200) => ({ path, op: 'equals', value });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Copy the example scenes and coverage into a temp project; config points at baseUrl. Returns { dir, configFile }. */
export function tempProject({ baseUrl, config = {}, scenes } = {}) {
  const dir = tempDir();
  cpSync(join(EXAMPLE_DIR, 'scenes'), join(dir, 'scenes'), { recursive: true });
  cpSync(join(EXAMPLE_DIR, 'coverage.json'), join(dir, 'coverage.json'));
  for (const [name, content] of Object.entries(scenes ?? {})) writeFileSync(join(dir, 'scenes', name), typeof content === 'string' ? content : JSON.stringify(content));
  const configFile = join(dir, 'e2e-demo.config.json');
  writeFileSync(configFile, JSON.stringify({ baseUrl, allowedHosts: ['127.0.0.1'], tokenEnv: 'SHOP_TOKEN', resultsFile: 'out/results.json', ...config }));
  return { dir, configFile };
}
