import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCommands } from '../src/tokenize.mjs';

const s = (x) => splitCommands(x);

test('plain words and whitespace', () => {
  assert.deepEqual(s('git   status\t-s'), [['git', 'status', '-s']]);
  assert.deepEqual(s(''), []);
  assert.deepEqual(s('   '), []);
});

test('single and double quotes keep their content as one word', () => {
  assert.deepEqual(s(`echo "git push --force" 'a b'`), [['echo', 'git push --force', 'a b']]);
  assert.deepEqual(s(`echo ""`), [['echo', '']]);
  assert.deepEqual(s(`echo a"b c"d`), [['echo', 'ab cd']]);
});

test('operators inside quotes do not split', () => {
  assert.deepEqual(s(`echo "a && b; c | d"`), [['echo', 'a && b; c | d']]);
  assert.deepEqual(s(`echo 'a; b'`), [['echo', 'a; b']]);
});

test('escapes', () => {
  assert.deepEqual(s('echo a\\ b'), [['echo', 'a b']]);
  assert.deepEqual(s('echo "say \\"hi\\""'), [['echo', 'say "hi"']]);
  assert.deepEqual(s('echo one \\\ntwo'), [['echo', 'one', 'two']]);
  assert.deepEqual(s('echo \\;'), [['echo', ';']]);
});

test('compound operators split commands', () => {
  assert.deepEqual(s('a && b || c; d | e & f'), [['a'], ['b'], ['c'], ['d'], ['e'], ['f']]);
  assert.deepEqual(s('a\nb\r\nc'), [['a'], ['b'], ['c']]);
});

test('subshell parens split', () => {
  assert.deepEqual(s('(cd x && git status)'), [['cd', 'x'], ['git', 'status']]);
});

test('command substitution is descended into, outer command kept', () => {
  assert.deepEqual(s('echo $(git reset --hard)'), [['echo', ''], ['git', 'reset', '--hard']]);
  assert.deepEqual(s('echo "$(git clean -fd)"'), [['echo', ''], ['git', 'clean', '-fd']]);
  assert.deepEqual(s('echo $(echo $(git gc --prune=now))').map((w) => w[0]), ['echo', 'echo', 'git']);
});

test('backticks are descended into', () => {
  assert.deepEqual(s('echo `git branch -D x`'), [['echo', ''], ['git', 'branch', '-D', 'x']]);
  assert.deepEqual(s('echo "`git branch -D x`"'), [['echo', ''], ['git', 'branch', '-D', 'x']]);
});

test('parens inside quotes inside a substitution do not end it early', () => {
  assert.deepEqual(s('echo $(echo ")" && git reset --hard)').at(-2), ['echo', ')']);
  assert.deepEqual(s('echo $(echo ")" && git reset --hard)').at(-1), ['git', 'reset', '--hard']);
});

test('heredoc bodies are data, not commands', () => {
  const cmd = 'cat <<EOF\ngit push --force\nEOF\ngit status';
  assert.deepEqual(s(cmd), [['cat'], ['git', 'status']]);
  assert.deepEqual(s("cat <<'END' > f.txt\ngit reset --hard\nEND\nls"), [['cat', '>', 'f.txt'], ['ls']]);
  assert.deepEqual(s('cat <<-EOF\n\tgit gc --prune=now\n\tEOF\nls'), [['cat'], ['ls']]);
});

test('here-string is not a heredoc', () => {
  assert.deepEqual(s('cat <<< hello\nls'), [['cat', '<<<', 'hello'], ['ls']]);
});

test('comments are dropped but # inside a word is kept', () => {
  assert.deepEqual(s('ls # git reset --hard'), [['ls']]);
  assert.deepEqual(s('echo a#b'), [['echo', 'a#b']]);
});

test('redirections with & do not split the command', () => {
  assert.deepEqual(s('npm test 2>&1 | tee out.txt'), [['npm', 'test', '2>&1'], ['tee', 'out.txt']]);
  assert.deepEqual(s('npm test &> out.txt'), [['npm', 'test', '&>', 'out.txt']]);
});

test('unterminated quotes and substitutions do not throw', () => {
  assert.deepEqual(s(`echo "abc`), [['echo', 'abc']]);
  assert.deepEqual(s(`echo 'abc`), [['echo', 'abc']]);
  assert.doesNotThrow(() => s('echo $(git reset --hard'));
  assert.doesNotThrow(() => s('echo `git'));
  assert.deepEqual(s('echo a\\'), [['echo', 'a']]);
});

test('deeply nested substitutions stop at a depth limit', () => {
  let cmd = 'git reset --hard';
  for (let i = 0; i < 12; i++) cmd = `echo $(${cmd})`;
  assert.doesNotThrow(() => s(cmd));
});
