import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGitCommand as ev, findGitCalls, analyzePush } from '../src/git-rules.mjs';

const blocked = (cmd, rule, cfg, ctx) => {
  const v = ev(cmd, cfg, ctx);
  assert.equal(v.allow, false, `expected block: ${cmd}`);
  assert.equal(v.rule, rule, `rule for: ${cmd}`);
  assert.ok(v.reason.length > 10, 'reason tells what to do');
};
const allowed = (cmd, cfg, ctx) => {
  const v = ev(cmd, cfg, ctx);
  assert.equal(v.allow, true, `expected allow: ${cmd} (${v.reason})`);
  assert.equal(v.rule, null);
};

test('force push to a protected branch is blocked; lease and feature branches are allowed', () => {
  blocked('git push --force origin main', 'force-push');
  blocked('git push -f origin master', 'force-push');
  blocked('git push origin +main', 'force-push');
  blocked('git push origin +HEAD:main', 'force-push');
  blocked('git push -uf origin main', 'force-push');
  allowed('git push --force origin feature/cart');
  allowed('git push --force-with-lease origin feature/cart');
  allowed('git push -f origin feature/cart');
});

test('force push with no branch named uses the current branch, blocks when unknown', () => {
  blocked('git push --force', 'force-push', {}, { currentBranch: 'main' });
  allowed('git push --force', {}, { currentBranch: 'feature/cart' });
  blocked('git push --force', 'force-push');
  blocked('git push --force --all origin', 'force-push');
});

test('blockForcePush all blocks lease too; off allows everything about force', () => {
  blocked('git push --force-with-lease origin feature/cart', 'force-push', { blockForcePush: 'all' });
  blocked('git push -f origin feature/cart', 'force-push', { blockForcePush: 'all' });
  allowed('git push origin feature/cart', { blockForcePush: 'all' });
  allowed('git push --force origin feature/cart', { blockForcePush: 'off' });
  blocked('git push --force origin main', 'push-protected', { blockForcePush: 'off' });
});

test('push directly to a protected branch', () => {
  blocked('git push origin main', 'push-protected');
  blocked('git push origin HEAD:master', 'push-protected');
  blocked('git push origin HEAD:refs/heads/main', 'push-protected');
  blocked('git push origin --delete main', 'push-protected');
  blocked('git push origin :main', 'push-protected');
  blocked('git push --all origin', 'push-protected');
  blocked('git push --mirror origin', 'push-protected');
  blocked('git push', 'push-protected', {}, { currentBranch: 'main' });
  blocked('git push origin HEAD', 'push-protected', {}, { currentBranch: 'master' });
  allowed('git push origin feature/main-page');
  allowed('git push -u origin feature/cart');
  allowed('git push', {}, { currentBranch: 'feature/cart' });
  allowed('git push');
  allowed('git push origin v1.2.0');
});

test('protected branch list is configurable', () => {
  blocked('git push origin release', 'push-protected', { protectedBranches: ['release'] });
  allowed('git push origin main', { protectedBranches: ['release'] });
  allowed('git push origin main', { rules: { 'push-protected': false } });
});

test('reset --hard blocked, soft and mixed allowed', () => {
  blocked('git reset --hard', 'reset-hard');
  blocked('git reset --hard HEAD~2', 'reset-hard');
  allowed('git reset --soft HEAD~1');
  allowed('git reset HEAD file.txt');
  allowed('git reset --mixed');
});

test('clean -f blocked, dry run and no-force allowed', () => {
  blocked('git clean -f', 'clean-force');
  blocked('git clean -fd', 'clean-force');
  blocked('git clean -xdf', 'clean-force');
  blocked('git clean --force -d', 'clean-force');
  allowed('git clean -n');
  allowed('git clean -fn');
  allowed('git clean --dry-run -f');
  allowed('git clean -d');
});

test('discarding every change: checkout . and restore .', () => {
  blocked('git checkout .', 'discard-all');
  blocked('git checkout -- .', 'discard-all');
  blocked('git restore .', 'discard-all');
  blocked('git restore --worktree .', 'discard-all');
  allowed('git restore --staged .');
  allowed('git checkout -- src/cart.js');
  allowed('git checkout feature/cart');
  allowed('git restore src/cart.js');
});

test('branch -D blocked, -d allowed', () => {
  blocked('git branch -D old-orders', 'branch-force-delete');
  blocked('git branch -d -f old-orders', 'branch-force-delete');
  blocked('git branch --delete --force old-orders', 'branch-force-delete');
  blocked('git branch -fd old-orders', 'branch-force-delete');
  allowed('git branch -d old-orders');
  allowed('git branch --delete old-orders');
  allowed('git branch feature/new');
  allowed('git branch -vv');
});

test('--no-verify and --no-gpg-sign anywhere', () => {
  blocked('git commit --no-verify -m wip', 'no-verify');
  blocked('git commit -n -m wip', 'no-verify');
  blocked('git commit -nm wip', 'no-verify');
  blocked('git push --no-verify origin feature/cart', 'no-verify');
  blocked('git merge --no-verify feature/cart', 'no-verify');
  blocked('git commit --no-gpg-sign -m wip', 'no-verify');
  allowed('git commit -m "use --no-verify never"');
  allowed('git commit -am wip');
  allowed('git push -n origin feature/cart');
});

test('rebasing a protected branch is blocked; rebasing a feature branch onto it is not', () => {
  allowed('git rebase main', {}, { currentBranch: 'feature/cart' });
  allowed('git rebase origin/master', {}, { currentBranch: 'feature/cart' });
  allowed('git rebase --onto main feature/a feature/b');
  blocked('git rebase main', 'rebase-protected', {}, { currentBranch: 'main' });
  blocked('git rebase -i HEAD~3', 'rebase-protected', {}, { currentBranch: 'main' });
  allowed('git rebase -i HEAD~3', {}, { currentBranch: 'feature/cart' });
  allowed('git rebase feature/other');
  allowed('git rebase --continue', {}, { currentBranch: 'main' });
  allowed('git rebase --abort');
  allowed('git rebase -x "make" feature/other');
});

test('config writes to user.* blocked, reads allowed', () => {
  blocked('git config user.name "Someone"', 'config-user');
  blocked('git config --global user.email shop' + '@example.test', 'config-user');
  blocked('git config --unset user.name', 'config-user');
  blocked('git config --add user.name x', 'config-user');
  blocked('git config set user.name x', 'config-user');
  allowed('git config user.name');
  allowed('git config --get user.email');
  allowed('git config --global --list');
  allowed('git config core.autocrlf true');
  allowed('git config pull.rebase true');
});

test('history rewriting and destructive maintenance', () => {
  blocked('git filter-branch --tree-filter x', 'filter-branch');
  blocked('git reflog expire --expire=now --all', 'reflog-expire');
  blocked('git reflog expire --expire-unreachable=now --all', 'reflog-expire');
  blocked('git gc --prune=now', 'gc-prune');
  allowed('git reflog');
  allowed('git reflog expire --expire=30.days --all');
  allowed('git gc');
  allowed('git gc --prune=2.weeks.ago');
});

test('each rule can be switched off on its own', () => {
  const off = (rule, cmd, ctx) => allowed(cmd, { rules: { [rule]: false } }, ctx);
  off('reset-hard', 'git reset --hard');
  off('clean-force', 'git clean -fd');
  off('discard-all', 'git checkout .');
  off('branch-force-delete', 'git branch -D x');
  off('no-verify', 'git commit --no-verify -m x');
  off('rebase-protected', 'git rebase -i HEAD~3', { currentBranch: 'main' });
  off('config-user', 'git config user.name x');
  off('filter-branch', 'git filter-branch');
  off('reflog-expire', 'git reflog expire --expire=now --all');
  off('gc-prune', 'git gc --prune=now');
  blocked('git reset --hard', 'reset-hard', { rules: { 'clean-force': false } });
});

test('global options, env prefixes and wrappers before git', () => {
  blocked('git -C ../shop-api reset --hard', 'reset-hard');
  blocked('git -c core.pager=cat reset --hard', 'reset-hard');
  blocked('git -C ../shop -c user.name=x push --force origin main', 'force-push');
  blocked('git --no-pager --git-dir=.git reset --hard', 'reset-hard');
  blocked('GIT_AUTHOR_NAME=x GIT_TRACE=1 git reset --hard', 'reset-hard');
  blocked('env FOO=1 git reset --hard', 'reset-hard');
  blocked('sudo git clean -fd', 'clean-force');
  blocked('/usr/bin/git reset --hard', 'reset-hard');
  blocked('git.exe reset --hard', 'reset-hard');
  allowed('git -C ../shop-api status');
});

test('compound commands: any part can block', () => {
  blocked('ls && git push --force origin main', 'force-push');
  blocked('npm test || git reset --hard', 'reset-hard');
  blocked('echo ok; git clean -fd', 'clean-force');
  blocked('git status | git reset --hard', 'reset-hard');
  blocked('echo $(git reset --hard)', 'reset-hard');
  blocked('echo `git branch -D x`', 'branch-force-delete');
  blocked('(cd shop && git reset --hard)', 'reset-hard');
  blocked('git status\ngit reset --hard', 'reset-hard');
  blocked('if true; then git reset --hard; fi', 'reset-hard');
  blocked('{ git reset --hard; }', 'reset-hard');
  blocked('bash -c "git reset --hard"', 'reset-hard');
  blocked("sh -c 'ls && git clean -fd'", 'clean-force');
  blocked('eval "git reset --hard"', 'reset-hard');
});

test('text that only mentions git is allowed', () => {
  allowed('echo "git push --force origin main"');
  allowed("echo 'git reset --hard'");
  allowed('grep "git clean -fd" docs.md');
  allowed('cat <<EOF\ngit reset --hard\nEOF');
  allowed('ls # git reset --hard');
  allowed('echo git reset --hard');
  allowed('git commit -m "never run git reset --hard"');
  allowed('gitk --all');
  allowed('npm test');
});

test('garbage input is allowed, never throws', () => {
  for (const v of [undefined, null, 42, {}, '', '   ', '))) && ;;; |||', '"unterminated', 'git', 'git -C']) allowed(v);
});

test('findGitCalls and analyzePush', () => {
  assert.deepEqual(findGitCalls('git -C dir push origin main && ls'), [{ sub: 'push', args: ['origin', 'main'] }]);
  assert.deepEqual(analyzePush(['origin', 'a:b', '+c'], 'cur'), { force: true, lease: false, targets: ['b', 'c'] });
  assert.deepEqual(analyzePush(['-o', 'ci.skip', 'origin'], 'cur').targets, ['cur']);
  assert.deepEqual(analyzePush(['--force-with-lease=x:y', 'origin', 'f']).lease, true);
});
