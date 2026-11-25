import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../src/tokenizer.mjs';
import { checkSql, DEFAULT_DENY_KEYWORDS, sha256 } from '../src/guard.mjs';

const words = (sql) => tokenize(sql).tokens.filter((t) => t.type === 'word').map((t) => t.text);
const rule = (sql, policy) => { const v = checkSql(sql, policy); return v.ok ? 'ok' : v.rule; };

describe('tokenizer', () => {
  test('semicolons inside strings, identifiers and comments are not separators', () => {
    for (const sql of [
      "SELECT ';' FROM t",
      'SELECT "a;b" FROM t',
      'SELECT [a;b] FROM t',
      'SELECT `a;b` FROM t',
      'SELECT 1 -- ; DROP TABLE t',
      'SELECT 1 /* ; DROP TABLE t */',
    ]) assert.equal(tokenize(sql).tokens.filter((t) => t.type === 'semi').length, 0, sql);
  });

  test('doubled quotes are escapes inside strings and identifiers', () => {
    assert.deepEqual(words("SELECT 'it''s; DROP' FROM t"), ['SELECT', 'FROM', 't']);
    assert.deepEqual(words('SELECT "a""; DROP" FROM t'), ['SELECT', 'FROM', 't']);
    assert.deepEqual(words('SELECT [a]]; DROP] FROM t'), ['SELECT', 'FROM', 't']);
  });

  test('block comments nest', () => {
    assert.deepEqual(words('SELECT /* a /* b */ DROP */ 1'), ['SELECT', '1']);
    assert.equal(tokenize('SELECT /* a /* b */ 1').rule, 'unterminated');
  });

  test('line comment ends at the newline', () => {
    assert.deepEqual(words('SELECT 1 -- DROP\nFROM t'), ['SELECT', '1', 'FROM', 't']);
    assert.deepEqual(words('SELECT 1 -- DROP\r\nFROM t'), ['SELECT', '1', 'FROM', 't']);
  });

  test('unterminated string, identifier and comment are errors that name the offset', () => {
    for (const sql of ["SELECT 'abc", 'SELECT "abc', 'SELECT [abc', 'SELECT `abc', 'SELECT /* abc']) {
      const t = tokenize(sql);
      assert.equal(t.rule, 'unterminated', sql);
      assert.match(t.error, /offset \d+/);
    }
  });

  test('executable and hint comments are errors', () => {
    assert.equal(tokenize('SELECT /*!50000 1 */').rule, 'executable-comment');
    assert.equal(tokenize('SELECT /*+ INDEX(t) */ 1').rule, 'executable-comment');
  });

  test('unicode letters and escapes form words; empty and whitespace-only give no tokens', () => {
    const sql = 'SELECT caf\u00e9, \u5217 FROM t';
    assert.deepEqual(words(sql), ['SELECT', 'caf\u00e9', '\u5217', 'FROM', 't']);
    assert.deepEqual(tokenize('').tokens, []);
    assert.deepEqual(tokenize(' \t\r\n ').tokens, []);
  });
});

describe('guard: shape', () => {
  test('plain select, trailing semicolons, comments around it', () => {
    assert.equal(rule('SELECT 1'), 'ok');
    assert.equal(rule('select * from orders;'), 'ok');
    assert.equal(rule('select 1;;'), 'ok');
    assert.equal(rule('/* why */ SELECT 1 -- done'), 'ok');
    assert.equal(rule('\n  SeLeCt count(*) FROM orders WHERE status = \'open\''), 'ok');
  });

  test('allowed CTE', () => {
    assert.equal(rule('WITH recent AS (SELECT id FROM orders) SELECT count(*) FROM recent'), 'ok');
    assert.equal(rule('with a as (select 1 as n), b as (select 2 as n) select * from a, b'), 'ok');
  });

  test('CTE that modifies data is denied by keyword', () => {
    assert.equal(rule('WITH d AS (DELETE FROM orders RETURNING id) SELECT * FROM d'), 'deny:delete');
  });

  test('WITH without SELECT, and other starts, are not-select', () => {
    assert.equal(rule('WITH a AS (SELECT 1)'), 'not-select');
    assert.equal(rule('WITH a AS (SELECT 1) UPDATE t SET x = 1'), 'not-select');
    assert.equal(rule('(SELECT 1)'), 'not-select');
    assert.equal(rule('SHOW TABLES'), 'not-select');
    assert.equal(rule("'SELECT 1'"), 'not-select');
    assert.equal(rule('"select" 1'), 'not-select');
  });

  test('select-into is denied', () => {
    assert.equal(rule('SELECT * INTO backup_orders FROM orders'), 'deny:into');
    assert.equal(rule('select id into #tmp from orders'), 'deny:into');
  });

  test('multiple statements are denied, however they are spaced', () => {
    assert.equal(rule('SELECT 1; SELECT 2'), 'multiple-statements');
    assert.equal(rule('SELECT 1;\nDROP TABLE orders'), 'multiple-statements');
    assert.equal(rule('SELECT 1; -- comment only is fine\n;'), 'ok');
    assert.equal(rule('SELECT 1; /* x */ SELECT 2'), 'multiple-statements');
  });

  test('empty, whitespace, comment-only and non-string input', () => {
    assert.equal(rule(''), 'empty');
    assert.equal(rule('   \n\t'), 'empty');
    assert.equal(rule('-- nothing'), 'empty');
    assert.equal(rule(';'), 'empty');
    assert.equal(rule(undefined), 'invalid-input');
    assert.equal(rule(42), 'invalid-input');
  });

  test('unterminated input is denied', () => {
    assert.equal(rule("SELECT 'oops"), 'unterminated');
    assert.equal(rule('SELECT 1 /* oops'), 'unterminated');
  });
});

describe('guard: deny list', () => {
  // A statement that uses the keyword in a way that makes it a word outside strings and comments.
  const sample = (k) => (k.endsWith('*') ? `SELECT ${k.slice(0, -1)}thing FROM t` : `SELECT 1 FROM t ${k.toUpperCase()}`);

  test('every default keyword is denied, in any case', () => {
    for (const k of DEFAULT_DENY_KEYWORDS) {
      // a phrase such as 'for update' may be reported under an earlier single-word entry (update); it is denied either way
      assert.match(rule(sample(k)), /^deny:/, k);
      assert.match(rule(sample(k).toLowerCase()), /^deny:/, `lower ${k}`);
      if (!k.includes(' ')) assert.equal(rule(sample(k)), `deny:${k}`, k);
    }
  });

  test('keywords inside strings, comments and quoted identifiers are not denied', () => {
    for (const k of ['update', 'delete', 'into', 'exec', 'xp_cmdshell', 'for update']) {
      assert.equal(rule(`SELECT '${k}' FROM t`), 'ok', `string ${k}`);
      assert.equal(rule(`SELECT 1 FROM t /* ${k} */`), 'ok', `block ${k}`);
      assert.equal(rule(`SELECT 1 FROM t -- ${k}`), 'ok', `line ${k}`);
      assert.equal(rule(`SELECT "${k}" FROM t`), 'ok', `double ${k}`);
      assert.equal(rule(`SELECT [${k}] FROM t`), 'ok', `bracket ${k}`);
    }
  });

  test('a keyword hidden by comments between words is still found', () => {
    assert.equal(rule('SELECT 1 FROM t FOR /* x */ UPDATE'), 'deny:update');
    assert.equal(rule('SELECT 1 FROM t FOR\n-- x\nSHARE'), 'deny:for share');
  });

  test('words that merely contain a keyword are fine', () => {
    assert.equal(rule('SELECT updated_at, deleted, inserted_by, dropoff, creator FROM t'), 'ok');
  });

  test('extra deny keywords are added to the defaults, never replace them', () => {
    assert.equal(rule('SELECT secret_col FROM t', { denyKeywords: ['secret_col'] }), 'deny:secret_col');
    assert.equal(rule('SELECT 1 INTO x', { denyKeywords: ['secret_col'] }), 'deny:into');
    assert.equal(rule('SELECT 1 FROM audit_log', { denyKeywords: ['audit*'] }), 'deny:audit*');
  });

  test('result carries a reason naming the keyword', () => {
    assert.match(checkSql('SELECT 1 FROM t WAITFOR DELAY 1').reason, /waitfor/);
  });
});

test('sha256 is stable hex', () => {
  assert.equal(sha256('a'), 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
});
