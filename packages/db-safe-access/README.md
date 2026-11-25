# @shipseat/db-safe-access

Read-only database access for an automated agent (guarded, and meant to be backed by a read-only database user), with a hand-off workflow where a human runs one line.

> Status: `reference`. Tested on Linux, macOS and Windows (Node 22+). No database driver is included; you plug in an engine.

Limits, up front: the guard is a keyword and structure check. It reduces risk but does not make every query safe. A function it does not know can still have side effects and get past it. Database permissions are the real boundary: give this package a read-only database user (see "Read-only database user" and [`SECURITY-MODEL.md`](SECURITY-MODEL.md)).

## The problem

Agents and developers need facts from a live database (counts, "does this column exist", a few sample rows). Giving them a connection means they can write, lock a table, or hammer the server, and nobody can say afterwards what was asked. So the facts get guessed, or someone pastes credentials where they should not be.

## What it does

- **Checks every query with a guard.** Exactly one statement, `SELECT` or `WITH ... SELECT` only, a deny list of writing, schema, permission, execution and locking keywords (matched outside strings, comments and quoted identifiers), a row cap, a time limit, a concurrency limit, a kill switch, and one audit line per attempt (with a hash of the SQL, not the SQL).
- **Hands off safely.** The agent writes a checks file. A human reviews it and runs one command. Every query is validated before any runs. Results land in a file the agent reads. The agent never holds credentials and never runs the command.
- **Utilities.** Poll for blocking sessions and print chains; write a deterministic schema snapshot; diff two snapshots.

The guard is defence in depth. It is not a replacement for database permissions: see "Read-only database user" below and [`SECURITY-MODEL.md`](SECURITY-MODEL.md).

## Quick start

`install.mjs` creates files in the current folder. Run it from the project where you want the `checks/` and `results/` folders, not from inside the package folder. `--dry-run` lists every change first and writes nothing.

```
node <path-to-shipseat>/packages/db-safe-access/install.mjs --dry-run   # lists every change it would make
node <path-to-shipseat>/packages/db-safe-access/install.mjs             # starter config, checks/ and results/ folders, runs the example
```

## Example

The bundled example uses the in-memory engine and a made-up shop. From this package folder:

```
cd examples
node ../src/commands/run-checks.mjs checks/shop-health.json --config db-safe-access.config.json
node ../src/commands/run-checks.mjs checks/bad.json --config db-safe-access.config.json   # refused, exit 1, nothing runs
node ../src/commands/guard.mjs "SELECT * FROM orders; DROP TABLE orders"                 # deny: multiple-statements
node ../src/commands/blocking.mjs --config db-safe-access.config.json --polls 1
node ../src/commands/snapshot-schema.mjs --config db-safe-access.config.json
```

The example checks files ship in `examples/checks`: `shop-health.json` (good) and `bad.json` (refused by the guard).

Under the Shipseat CLI (see the root `README.md`; note the `--` before the arguments, which go to the plugin), from the same `examples` folder:

```
shipseat run db-safe-access example
shipseat run db-safe-access run-checks -- checks/shop-health.json --config db-safe-access.config.json
```

The agent's side is described in [`skill/SKILL.md`](skill/SKILL.md). Give that file to the agent as a skill or paste it into its instructions.

### The hand-off, step by step

1. The agent writes `checks/<name>.json`: `{ "name", "purpose", "queries": [{ "id", "sql", "maxRows"? }] }`.
2. A human reads it (the `purpose` says why) and runs `shipseat run db-safe-access run-checks -- checks/<name>.json`.
3. The command validates every query with the guard first. One bad query refuses the whole file and nothing runs. Otherwise the queries run one at a time and `results/<name>.<timestamp>.json` is written: rows, truncation, timings. No credentials, no SQL text (only its hash).
4. The agent reads the results file.

A query that fails while running (timeout, engine error) is recorded in the results file and the rest continue. Each run writes a new timestamped results file; the database is only read.

## Commands

| Command | What it does | Exit code |
|---|---|---|
| `run-checks <file or name>` | Run a checks file (a bare name means `<checksDir>/<name>.json`) | 0 all ok, 1 refused or a query failed, 2 usage |
| `guard "<sql>"` or `guard --file <path>` | Print the guard verdict | 0 allowed, 1 denied |
| `blocking [--polls N] [--interval-ms N]` | Poll `engine.blocking()` and print blocking chains | 0 none found, 1 found |
| `snapshot-schema [--out file]` | Write a sorted JSON snapshot; says "unchanged" and writes nothing if the file already holds it | 0 |
| `diff-schema <a.json> <b.json> [--out file]` | Added, removed, changed objects; `--out` writes the machine-readable report | 0 same, 1 different |

All commands take `--config <file>` and `--engine-module <path>`. Without `--engine-module` the in-memory engine is used. Without `--config`, `db-safe-access.config.json` in the current folder is used if it exists, else defaults. All output is Shipseat log lines (JSON).

## Engines

An engine is an object with three async methods:

```
query(sql, { maxRows, timeoutMs, signal }) -> { columns: [string], rows: [{ column: value }] }
blocking() -> [{ blockerId, blockedId, waitMs, resource }]
snapshotSchema() -> SchemaSnapshot   // see src/schema.mjs for the shape
```

Point `--engine-module` at a module that exports `createEngine(config)` (`config` is the loaded config, including `engineOptions`). The module reads its credentials from environment variables that it documents. Credentials are never in the config file. Under `shipseat run`, list those variable names in `shipseat.config.json` under `"env": { "db-safe-access": [...] }`, or they do not reach the module. Check your engine with the conformance suite:

```js
import { defineReadEngineConformance } from '@shipseat/db-safe-access/conformance';
defineReadEngineConformance('my-engine', () => createEngine(config), { rowsSql: 'SELECT ...' });
```

`src/engines/memory.mjs` is the in-memory engine used for tests and the example. It answers only `SELECT <*|count(*)|columns> FROM <table> [WHERE col = 'x'] [LIMIT n]` over a tiny shop dataset.

## Configuration

`db-safe-access.config.json`. Relative paths resolve against the config file's folder (against the current folder when there is no file). Unknown keys are rejected.

| Setting | Default | Meaning |
|---|---|---|
| `maxRows` | `1000` | Row cap per query. A checks file's `maxRows` can lower it, never raise it. Extra rows are dropped and `truncated: true` is set |
| `timeoutMs` | `10000` | Time limit per query. Passed to the engine and enforced with an abort signal |
| `maxConcurrent` | `1` | Guarded queries at once, per process |
| `queueTimeoutMs` | `5000` | How long a caller waits for a free slot before failing |
| `denyKeywords` | `[]` | Words to refuse in addition to the built-in list (`DEFAULT_DENY_KEYWORDS`). Entries with spaces are word sequences, entries ending in `*` are prefixes. The built-ins cannot be removed |
| `killSwitchFile` | `db-safe-access.kill` | If this file exists, every query is refused |
| `killSwitchEnv` | `DB_SAFE_ACCESS_KILL` | If this environment variable is `1`, every query is refused. `shipseat run` passes `DB_SAFE_ACCESS_KILL` through (the manifest asks for it). If you pick another name, add it to `"env": { "db-safe-access": ["<name>"] }` in `shipseat.config.json`; until you do, every query under `shipseat run` is refused, because the switch could not reach the package |
| `logSql` | `false` | Put the SQL text in audit lines (otherwise only its sha256) |
| `checksDir` | `checks` | Where a bare checks name is looked up |
| `resultsDir` | `results` | Where results files and the default snapshot are written |
| `engineOptions` | `{}` | Passed to `createEngine`. No credentials here |
| `blockingPolls` | `3` | Default for `blocking --polls` |
| `blockingIntervalMs` | `1000` | Default for `blocking --interval-ms` |

## Read-only database user

Do this in the database. The guard checks text; the database enforces permissions.

- Create a dedicated login used only by this package. Never reuse an application or admin login.
- Grant only read access, and only to the schemas and tables you are willing to share. Prefer views that leave out personal columns. Grant nothing else: no write, no schema change, no execute on procedures, no file or network functions.
- Set limits on the user itself: a statement timeout, a connection limit, a low resource or workload class, and read-only transactions where the dialect supports a per-user default. This is what caps load for real, across every process.
- Point it at a read replica or a restored copy when you have one.
- Keep the password out of files: set it as an environment variable that your engine module reads, injected by your secrets manager.
- Check the setup by trying a write as that user, and see it fail.

How each dialect names these things differs (roles and grants in PostgreSQL and MySQL, database roles and server permissions in SQL Server, and so on); see your database's documentation. This package ships no dialect scripts on purpose.

## What it logs

| Event | When |
|---|---|
| `query.allow` | A query passed the guard and ran. Fields: `sqlSha256`, `outcome` (`ok`, `timeout`, `error`), `rows`, `truncated`, `durationMs` |
| `query.deny` | Refused: bad SQL, kill switch, or no free slot. Fields: `sqlSha256`, `rule`, `durationMs` |
| `checks.deny`, `checks.problem` | A checks file was refused, naming each query id and rule |
| `checks.done`, `snapshot.written`, `snapshot.unchanged`, `diff.change`, `diff.same`, `blocking.chain` | Command results |

## How it fits

Runs under `shipseat run db-safe-access <command>`. It provides and requires no ports. Logs follow the Shipseat log contract. See [`docs/operations.md`](docs/operations.md) and [`SECURITY-MODEL.md`](SECURITY-MODEL.md).

## Upgrade and uninstall

`install.mjs` may create, in the current folder: `db-safe-access.config.json`, `checks/`, `results/`. It never overwrites a file. To uninstall, delete those and the package folder. Results files and snapshots are plain JSON you can keep or delete.
