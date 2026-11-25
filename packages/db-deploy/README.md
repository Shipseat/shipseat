# @shipseat/db-deploy

Versioned, journaled database deployment. Plain SQL files in, a ledger in the database, nothing silently re-run.

> Status: `reference`. See `shipseat-plugin.json` for the role and the platforms it is tested on.

## The problem

Teams apply SQL migration files by hand or with ad-hoc scripts. There is no record of what ran, an edited file runs again without anyone noticing, a failure leaves half-applied state, and each environment ends up with different data. Fixing that after the fact means reading every database by eye.

## What it does

- Reads migrations from `<root>/<engine>/<catalog>/<kind>/NNN_description.sql`.
- Records every applied file in a ledger inside the database: key, sha256 fingerprint, applied-at (UTC), duration, tool version.
- Rejects a file whose content changed after it was applied, and a ledgered file that disappeared (unless `--allow-missing`).
- Runs each file and its ledger row in one transaction. A failure rolls back, writes no ledger row, and stops the run. This guarantee depends on the engine running DDL inside a transaction; some databases cannot roll DDL back, so a failed file may leave part of its changes there. The bundled memory engine is for tests and demos. Real engines are contributions (see "Writing an engine").
- Skips files by environment (`-- env:` header, production list for `non-prod`) and by opt-in (`maintenance`).
- `check` lints the files in CI without a database.

Files are dialect-specific. There is no portability promise between engines. The only database-specific code is a small engine module (see "Writing an engine").

Layout:

```
db/
  postgres/                 engine (dialect)
    shop/                   catalog (one database)
      schema/001_create_customers.sql
      static-data/001_order_statuses.sql
      non-prod/001_sample_data.sql
      maintenance/001_reindex_orders.sql
```

Kinds run in `kindOrder` (default `schema`, `static-data`, `non-prod`, `maintenance`), then by number. `non-prod` does not run in an environment listed in `productionEnvironments`. `maintenance` runs only with `--include maintenance`. Numbers are zero-padded, unique and gapless per catalog and kind, starting at 1; `check` enforces it.

## Quick start

Run from the project folder where you want `db-deploy.config.json` (it is written in the current folder), using the path to this package. From the Shipseat repository root that is:

```
node packages/db-deploy/install.mjs --dry-run   # lists every change it would make, writes nothing
node packages/db-deploy/install.mjs             # writes a starter config if missing, runs the example
```

## Example

`examples/shop/` is a made-up shop database with two catalogs (`shop`, `audit`), files in every kind and an `-- env: dev,test` header. The commands below use the in-memory engine with a state file, so the ledger survives between runs.

```
cd examples/shop
node ../../src/bin/check.mjs                  # files only, no database
node ../../src/bin/plan.mjs --env dev         # 10 files would apply, 2 skipped (maintenance)
node ../../src/bin/apply.mjs --env dev        # applies 10 files
node ../../src/bin/apply.mjs --env dev        # "nothing to apply: 0 files applied", ledger unchanged
# edit db/postgres/shop/schema/001_create_customers.sql, then:
node ../../src/bin/verify.mjs --env dev       # exit 1: file changed after it was applied (both fingerprints)
```

Delete `examples/shop/.db-deploy-state.json` to reset the demo. Through the Shipseat CLI (see the root `README.md`; arguments for the plugin go after `--`) the same commands are `shipseat run db-deploy plan -- --env dev` and so on; `shipseat run db-deploy example` runs the whole walk in memory.

## Commands

| Command | What |
|---|---|
| `plan` | Lists exactly what `apply` would do. Changes nothing, not even the ledger. Refuses for the same reasons `apply` would. |
| `apply` | Applies pending files in order, one transaction per file. Stops at the first failure. |
| `verify` | Compares ledger and disk: edited files, missing files, files on disk not yet applied. Exit 1 on any difference. |
| `check` | Files only, no database: file names, numbering unique and gapless, header syntax, empty files, forbidden patterns, mixed CRLF/LF. Reports every violation with file and line. |
| `example` | Runs the bundled shop example twice, in memory. |

Common flags: `--config <file>` (default `db-deploy.config.json`), `--env <name>` (required for `plan`, `apply`, `verify`), `--catalog <name>`, `--include <kind>` (repeat or comma-separate), `--engine-module <path>`, `--allow-missing` (`plan` and `apply`). Exit code 0 on success, 1 on any refusal or failure. Output is Shipseat log lines (JSON); problems are logged as `db-deploy.problem` or `db-deploy.violation` events, one per file.

## Files and headers

- The ledger `key` is `<kind>/<file name>`, for example `schema/001_create_customers.sql`. Each catalog has its own ledger in its own database, so the key only needs to be unique within a catalog.
- A file name is `NNN_description.sql`: three or more digits, then letters, digits, `-` and `_`.
- The fingerprint is sha256 of the content with line endings turned into LF, trailing spaces and tabs trimmed on every line, and trailing blank lines removed. Changing line endings or trailing whitespace is not an edit.
- A first-lines header comment limits a file to some environments. `-- env: dev,test` runs only there. `-- env: !prod` (or `!prod,!staging`) runs everywhere else. Allowed and excluded names cannot be mixed. The header must come before the first statement. A skipped file is logged with the reason and is not ledgered, so it runs later in an environment that allows it.

## Configuration

`db-deploy.config.json`. Every key is optional. Unknown keys are rejected. `root` is relative to the config file.

| Setting | Default | Meaning |
|---|---|---|
| `root` | `db` | Directory that holds the engine directories |
| `engine` | `sql` | Dialect directory name under `root` (for example `postgres`, `mssql`). It only picks which files to read. The module that talks to the database is chosen with `--engine-module` (default: the in-memory engine) |
| `catalogs` | `["main"]` | Catalogs (databases) to deploy, in this order. One entry is fine |
| `kindOrder` | `["schema","static-data","non-prod","maintenance"]` | Kinds and the order they apply in |
| `productionEnvironments` | `["prod","production"]` | Environments where `non-prod` files never run |
| `forbidden` | `{}` | Per kind, regex strings (case-insensitive) that `check` rejects. Empty by default, so `check` forbids nothing until you set it. Example: `{"schema": ["\\bdrop\\s+table\\b"]}` |
| `ledgerTable` | `deploy_ledger` | Ledger table name, passed to the engine |
| `engineOptions` | `{}` | Opaque object passed to the engine module. The memory engine reads `stateFile` and `failToken` |

## Writing an engine

An engine is a module that exports `createEngine(config)` and returns:

| Method | Contract |
|---|---|
| `ensureLedger(catalog)` | Create the ledger (named `config.ledgerTable`) if missing. Never changes rows. |
| `listApplied(catalog)` | `[{ key, fingerprint, appliedAt }]`, oldest first. `[]` if the ledger does not exist yet. Read-only. |
| `applyFile(catalog, { key, sql, fingerprint, durationMs?, toolVersion? })` | Run `sql` and insert the ledger row in one transaction. On failure roll back both and throw an error that carries the database message. Refuse a key that is already ledgered. |
| `close()` | Release connections. |

Prove it with the conformance suite in your own test file:

```js
import { defineEngineConformance } from '@shipseat/db-deploy/conformance';
import { createEngine } from './my-engine.mjs';

defineEngineConformance('my-engine', () => createEngine(testConfig), {
  okSql: 'SELECT 1;',
  failingSql: 'SELECT 1;\nSELECT * FROM table_that_does_not_exist;', // must fail after its first statement ran
});
```

The suite covers ledger idempotence, atomic apply and ledger row, rollback on failure and the `listApplied` shape. Use it against a real database in your own CI. No real driver ships in this package. Use it with `--engine-module ./my-engine.mjs`. Read connection secrets from environment variables inside your engine, never from the config file.

## How it fits

Shipseat tools log through `@shipseat/log`, and this package follows the same plugin manifest as the others. It does not need a provider port. A delivery pipeline runs `check` on every pull request and `plan` then `apply` per environment.

## Upgrade and uninstall

- Upgrade: replace the package. The ledger layout is owned by your engine and is not changed by this package; a new tool version only changes the `toolVersion` recorded on new rows.
- Uninstall: delete the package. The ledger table in each database stays and can be dropped by hand. The migration files are plain SQL and stay valid.

## More

- [`docs/operations.md`](docs/operations.md)
- [`SECURITY-MODEL.md`](SECURITY-MODEL.md)
