// Git command rules. evaluateGitCommand is a pure function: command text in, verdict out.
import { splitCommands } from './tokenize.mjs';
import { withDefaults } from './config.mjs';

const RESERVED = new Set(['{', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'time']);
const WRAPPERS = new Set(['env', 'command', 'sudo', 'exec', 'nohup', 'nice', 'builtin']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const PUSH_WITH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
const REBASE_WITH_VALUE = new Set(['-x', '--exec', '-s', '--strategy', '-X', '--strategy-option']);
const MAX_SHELL_DEPTH = 3;

const base = (w) => w.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');

/** Letters of all short-option clusters (`-fdx` gives f, d, x) before any `--`. */
function letters(args) {
  const out = new Set();
  for (const a of args) {
    if (a === '--') break;
    if (/^-[A-Za-z]+$/.test(a)) for (const ch of a.slice(1)) out.add(ch);
  }
  return out;
}
const hasLong = (args, name) => args.some((a) => a === name || a.startsWith(`${name}=`));

function parseGit(words) {
  let i = 0;
  while (i < words.length && words[i].startsWith('-')) i += GLOBAL_WITH_VALUE.has(words[i]) ? 2 : 1;
  return { sub: words[i] ?? '', args: words.slice(i + 1) };
}

/** Index of the program word in a simple command, after env assignments, wrappers (env, sudo, ...) and shell keywords. */
export function programIndex(words) {
  let wrapped = false;
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i];
    if (RESERVED.has(w) || /^[A-Za-z_]\w*=/.test(w)) continue;
    if (WRAPPERS.has(base(w))) { wrapped = true; continue; }
    if (wrapped && w.startsWith('-')) continue;
    break;
  }
  return i;
}

/**
 * Find every git invocation in a command line, including ones behind env prefixes, `git -C dir`,
 * wrappers (env, sudo, ...), subshells, backticks and `bash -c "..."`.
 * @param {string} command
 * @returns {{sub: string, args: string[]}[]}
 */
export function findGitCalls(command, depth = 0) {
  const calls = [];
  for (const words of splitCommands(command)) {
    const i = programIndex(words);
    if (i >= words.length) continue;
    const prog = base(words[i]);
    if (prog === 'git') calls.push(parseGit(words.slice(i + 1)));
    else if (depth < MAX_SHELL_DEPTH && SHELLS.has(prog)) {
      const c = words.findIndex((w, k) => k > i && /^-[a-z]*c$/.test(w));
      if (c >= 0 && words[c + 1] !== undefined) calls.push(...findGitCalls(words[c + 1], depth + 1));
    } else if (depth < MAX_SHELL_DEPTH && prog === 'eval') calls.push(...findGitCalls(words.slice(i + 1).join(' '), depth + 1));
  }
  return calls;
}

/**
 * Work out what a `git push` would push.
 * targets holds branch names; `*` means every branch (--all, --mirror); null means unknown.
 * @returns {{force: boolean, lease: boolean, targets: (string|null)[]}}
 */
export function analyzePush(args, currentBranch) {
  const positional = [];
  let force = letters(args).has('f') || hasLong(args, '--force');
  const lease = hasLong(args, '--force-with-lease');
  let everything = hasLong(args, '--all') || hasLong(args, '--mirror');
  let rest = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (rest) positional.push(a);
    else if (a === '--') rest = true;
    else if (PUSH_WITH_VALUE.has(a)) i++;
    else if (!a.startsWith('-')) positional.push(a);
  }
  const targets = [];
  for (const spec of positional.slice(1)) {
    if (spec.startsWith('+')) force = true;
    const dst = spec.replace(/^\+/, '').split(':').pop();
    const name = dst.replace(/^refs\/heads\//, '');
    targets.push(name === 'HEAD' || name === '' ? currentBranch ?? null : name);
  }
  if (!targets.length) targets.push(currentBranch ?? null);
  if (everything) targets.push('*');
  return { force, lease, targets };
}

const isProtected = (name, cfg) => name === '*' || cfg.protectedBranches.includes(name);
const stripRemote = (name) => name.replace(/^[^/]+\//, '');
const isProtectedRef = (name, cfg) => isProtected(name, cfg) || isProtected(stripRemote(name), cfg);

const RULES = {
  'no-verify': ({ sub, args }) => (hasLong(args, '--no-verify') || hasLong(args, '--no-gpg-sign') || (sub === 'commit' && letters(args).has('n')))
    ? 'Skipping hooks or signing (--no-verify, --no-gpg-sign) is blocked. Fix what the hook reports instead of bypassing it.' : null,

  'push-protected': ({ sub, args }, cfg, branch) => {
    if (sub !== 'push') return null;
    const hit = analyzePush(args, branch).targets.find((t) => t !== null && isProtected(t, cfg));
    return hit === undefined ? null : `Pushing directly to ${hit === '*' ? 'all branches' : hit} is blocked. Push a feature branch and open a pull request.`;
  },

  'reset-hard': ({ sub, args }) => (sub === 'reset' && hasLong(args, '--hard'))
    ? 'git reset --hard throws away uncommitted work. Use git stash, or git reset --soft / --mixed, instead.' : null,

  'clean-force': ({ sub, args }) => {
    if (sub !== 'clean') return null;
    const l = letters(args);
    const forced = l.has('f') || hasLong(args, '--force');
    const dry = l.has('n') || hasLong(args, '--dry-run');
    return forced && !dry ? 'git clean -f deletes untracked files for good. Run git clean -n first and delete the listed files by name.' : null;
  },

  'discard-all': ({ sub, args }) => {
    if (sub !== 'checkout' && sub !== 'restore') return null;
    if (!args.some((a) => a === '.' || a === ':/')) return null;
    if (sub === 'restore' && (hasLong(args, '--staged') || letters(args).has('S')) && !hasLong(args, '--worktree') && !letters(args).has('W')) return null;
    return `git ${sub} . discards every uncommitted change. Name the specific files, or git stash to keep the work.`;
  },

  'branch-force-delete': ({ sub, args }) => {
    if (sub !== 'branch') return null;
    const l = letters(args);
    const forced = l.has('D') || ((l.has('d') || hasLong(args, '--delete')) && (l.has('f') || hasLong(args, '--force')));
    return forced ? 'Force-deleting a branch (-D) can lose unmerged commits. Use git branch -d, which refuses unmerged branches.' : null;
  },

  'rebase-protected': ({ sub, args }, cfg, branch) => {
    if (sub !== 'rebase' || ['--abort', '--continue', '--skip', '--quit'].some((f) => args.includes(f))) return null;
    // Rebasing a feature branch onto a protected one is normal. Only rewriting a protected branch itself is blocked.
    if (branch && cfg.protectedBranches.includes(branch)) return `Rebasing while ${branch} is checked out rewrites a protected branch. Switch to a feature branch first.`;
    return null;
  },

  'config-user': ({ sub, args }) => {
    if (sub !== 'config') return null;
    const pos = args.filter((a) => !a.startsWith('-'));
    const keyAt = pos[0] === 'set' || pos[0] === 'unset' ? 1 : 0;
    const key = pos[keyAt] ?? '';
    if (!/^user\./i.test(key)) return null;
    const writes = pos[0] === 'set' || pos[0] === 'unset' || pos.length > keyAt + 1
      || ['--unset', '--unset-all', '--add', '--replace-all', '--edit'].some((f) => hasLong(args, f)) || letters(args).has('e');
    return writes ? `Changing ${key} rewrites who commits are attributed to. Ask the repository owner to change it.` : null;
  },

  'filter-branch': ({ sub }) => (sub === 'filter-branch')
    ? 'git filter-branch rewrites all history. Use a reviewed, documented process on a copy of the repository.' : null,

  'reflog-expire': ({ sub, args }) => (sub === 'reflog' && args.includes('expire') && args.some((a) => /^--expire(-unreachable)?=now$/.test(a)))
    ? 'Expiring the reflog immediately removes the only way to recover lost commits. Leave the default expiry.' : null,

  'gc-prune': ({ sub, args }) => (sub === 'gc' && args.includes('--prune=now'))
    ? 'git gc --prune=now permanently deletes unreachable objects. Run plain git gc.' : null,
};

function forcePushReason({ sub, args }, cfg, branch) {
  if (sub !== 'push' || cfg.blockForcePush === 'off') return null;
  const { force, lease, targets } = analyzePush(args, branch);
  if (cfg.blockForcePush === 'all') {
    return force || lease ? 'Force pushing is blocked for every branch. Push normally, or ask the owner to allow it.' : null;
  }
  if (!force) return null;
  if (targets.includes(null)) return 'Force push blocked: cannot tell which branch it would overwrite. Name the branch explicitly, and use --force-with-lease on a feature branch.';
  const hit = targets.find((t) => isProtected(t, cfg));
  return hit === undefined ? null : `Force push to ${hit === '*' ? 'all branches' : hit} is blocked. Use --force-with-lease on a feature branch, or open a pull request.`;
}

function evalCall(call, cfg, branch) {
  const forced = forcePushReason(call, cfg, branch);
  if (forced) return { rule: 'force-push', reason: forced };
  for (const [rule, fn] of Object.entries(RULES)) {
    if (!cfg.rules[rule]) continue;
    const reason = fn(call, cfg, branch);
    if (reason) return { rule, reason };
  }
  return null;
}

/**
 * Judge a shell command line. Only git invocations are inspected; text that merely mentions git
 * (for example inside an echo string) is allowed.
 * @param {string} command
 * @param {object} [config] dev-guards config; missing keys use the defaults
 * @param {{currentBranch?: string}} [ctx] checked-out branch, when known (used for pushes with no branch named)
 * @returns {{allow: boolean, rule: string|null, reason: string}}
 */
export function evaluateGitCommand(command, config = {}, ctx = {}) {
  if (typeof command === 'string' && command.trim()) {
    const cfg = withDefaults(config);
    for (const call of findGitCalls(command)) {
      const hit = evalCall(call, cfg, ctx.currentBranch);
      if (hit) return { allow: false, ...hit };
    }
  }
  return { allow: true, rule: null, reason: '' };
}
