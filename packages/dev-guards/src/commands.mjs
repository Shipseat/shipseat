// The four plugin commands: install, uninstall, mcp-config, check. Each returns an exit code.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '@shipseat/log';
import { loadConfig } from './config.mjs';
import { evaluateGitCommand } from './git-rules.mjs';
import { planMcp } from './mcp.mjs';
import { HOOKS, planInstall, planUninstall } from './settings.mjs';

const VALUE_FLAGS = ['dir', 'hooks', 'config', 'branch'];
const BOOL_FLAGS = ['dry-run', 'pretty'];
const HOOKS_DIR = fileURLToPath(new URL('../hooks/', import.meta.url));

/** Parse `--flag value` and `--switch` arguments. Throws on an unknown flag. */
export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith('--')) positional.push(a);
    else if (BOOL_FLAGS.includes(a.slice(2))) flags[a.slice(2)] = true;
    else if (VALUE_FLAGS.includes(a.slice(2))) {
      if (argv[i + 1] === undefined) throw new Error(`flag ${a} needs a value`);
      flags[a.slice(2)] = argv[++i];
    } else throw new Error(`unknown flag ${a}`);
  }
  return { flags, positional };
}

async function run(component, argv, { stream = process.stdout, cwd = process.cwd(), env = process.env } = {}, fn) {
  let parsed;
  const make = (format) => createLogger({ repo: env.SHIPSEAT_REPO || 'shipseat', component, stream, format });
  try { parsed = parseArgs(argv); } catch (err) { make('json').error('args.invalid', err.message); return 1; }
  const log = make(parsed.flags.pretty ? 'pretty' : 'json');
  try { return await log.action(component, () => fn({ ...parsed, log, root: resolve(cwd, parsed.flags.dir ?? '.') })); } catch { return 1; }
}

function readJsonFile(file) {
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(`${file}: cannot read as JSON (${err.message})`); }
}

function writeJsonFile(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function hookCommand(root, name) {
  // POSIX shells resolve `..` from the physical cwd, so a root reached through a symlink (macOS /var -> /private/var)
  // must be measured from its real path. Windows resolves `..` lexically from the cwd as given, so keep root there.
  const base = process.platform !== 'win32' && existsSync(root) ? realpathSync(root) : root;
  const rel = relative(base, join(HOOKS_DIR, `${name}.mjs`)).replaceAll('\\', '/');
  if (isAbsolute(rel)) throw new Error(`hook ${name} lives on a different drive than ${root}; relative path impossible`);
  return `node ${/^[\w./@-]+$/.test(rel) ? rel : `"${rel}"`}`;
}

function editSettings(mode, argv, io) {
  return run(mode, argv, io, ({ flags, log, root }) => {
    const names = flags.hooks ? flags.hooks.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const unknown = (names ?? []).filter((n) => !HOOKS[n]);
    if (unknown.length) throw new Error(`unknown hook ${unknown.join(', ')}; choose from ${Object.keys(HOOKS).join(', ')}`);
    if (mode === 'install' && !names?.length) throw new Error(`pick hooks explicitly with --hooks (nothing is installed by default); choose from ${Object.keys(HOOKS).join(', ')}`);
    const file = join(root, '.claude', 'settings.json');
    const before = readJsonFile(file);
    const { next, changes } = mode === 'install'
      ? planInstall(before, names.map((name) => ({ name, command: hookCommand(root, name) })))
      : planUninstall(before, names);
    for (const c of changes) log.info(`${mode}.hook.${c.action}`, `${c.hook} (${c.trigger}): ${c.command}`, c);
    const changed = changes.filter((c) => c.action !== 'unchanged');
    if (!changed.length) { log.info(`${mode}.noop`, 'nothing to change; already up to date'); return 0; }
    if (flags['dry-run']) log.info(`${mode}.write.plan`, `would write ${file}`);
    else { writeJsonFile(file, next); log.info(`${mode}.write`, `wrote ${file}`); }
    log.info(`${mode}.manifest`, flags['dry-run'] ? 'side effects if run for real' : 'side effects', { files: [file], hooks: changed.map((c) => c.hook), untouched: [join(root, '.claude', 'settings.local.json')] });
    return 0;
  });
}

/** `install --hooks a,b [--dry-run] [--dir <repo>]` */
export const installCommand = (argv, io) => editSettings('install', argv, io);
/** `uninstall [--hooks a,b] [--dry-run] [--dir <repo>]` */
export const uninstallCommand = (argv, io) => editSettings('uninstall', argv, io);

/** `mcp-config [--dry-run] [--dir <repo>] [--config <file>]` */
export function mcpConfigCommand(argv, io) {
  return run('mcp-config', argv, io, ({ flags, log, root }) => {
    const config = flags.config ? loadConfig(root, resolve(root, flags.config)) : loadConfig(root);
    const file = join(root, '.mcp.json');
    const { next, changes } = planMcp(readJsonFile(file), config.mcpServers);
    for (const c of changes) log.info(`mcp.${c.action}`, `server ${c.name}`, c.entry ? { entry: c.entry } : {});
    if (!changes.some((c) => c.action !== 'unchanged')) { log.info('mcp.noop', 'nothing to change; .mcp.json is already up to date'); return 0; }
    if (flags['dry-run']) log.info('mcp.write.plan', `would write ${file}`);
    else { writeJsonFile(file, next); log.info('mcp.write', `wrote ${file}`); }
    return 0;
  });
}

/** `check "<command>" [--branch <name>] [--config <file>]`: print the guard-git verdict. Exit 2 when blocked. */
export function checkCommand(argv, io) {
  return run('check', argv, io, ({ flags, positional, log, root }) => {
    const command = positional.join(' ');
    if (!command.trim()) throw new Error('give the command to check, for example: check "git push --force origin main"');
    const config = flags.config ? loadConfig(root, resolve(root, flags.config)) : loadConfig(root);
    const v = evaluateGitCommand(command, config, { currentBranch: flags.branch });
    if (v.allow) log.info('check.allow', 'allowed');
    else log.warn('check.block', v.reason, { rule: v.rule });
    return v.allow ? 0 : 2;
  });
}
