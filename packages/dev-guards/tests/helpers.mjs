// Test helpers: temp project dirs and spawning hook scripts.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateLine } from '@shipseat/log';

export const PKG = fileURLToPath(new URL('..', import.meta.url));

/**
 * A temp project dir. `near: true` puts it inside the package (gitignored out/), on the same drive and tree,
 * like a real repo that has the package in node_modules; the OS temp dir can sit on another drive (CI Windows).
 */
export function tempDir(t, { near = false } = {}) {
  const base = near ? join(PKG, 'out') : tmpdir();
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'dev-guards-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Spawn a hook script with `input` on stdin (string or object). Returns {status, lines, stderr}. */
export function spawnHook(name, input, { root, env = {} } = {}) {
  const stdin = typeof input === 'string' ? input : JSON.stringify(input);
  const r = spawnSync(process.execPath, [join(PKG, 'hooks', `${name}.mjs`)], {
    input: stdin, encoding: 'utf8', cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
  });
  const lines = r.stderr.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  for (const line of lines) if (validateLine(line).length) throw new Error(`stderr line breaks the log contract: ${l(line)}`);
  return { status: r.status, lines, stderr: r.stderr };
}
const l = (line) => JSON.stringify(line);

export const bash = (command, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, session_id: 's1', ...extra });

/** Spawn a command script (install.mjs or src/cli/*.mjs). Returns {status, lines}. */
export function spawnCli(entry, args, { cwd } = {}) {
  const r = spawnSync(process.execPath, [join(PKG, entry), ...args], { encoding: 'utf8', cwd });
  return { status: r.status, lines: r.stdout.split('\n').filter(Boolean).map((x) => JSON.parse(x)), stderr: r.stderr };
}
