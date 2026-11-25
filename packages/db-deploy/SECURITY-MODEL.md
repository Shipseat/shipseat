# Security model: db-deploy

`db-deploy` runs SQL against your databases. Treat the migration files like code that deploys with production credentials.

## What it can do

- Execute every statement in every migration file it finds under `<root>/<engine>/<catalog>/`, through the engine module you choose.
- Write one ledger row per applied file.
- Load and run the JavaScript module given by `--engine-module`.
- Write a state file only when the memory engine is configured with `stateFile` (demo use).

It does not spawn programs, open network connections by itself, or send data anywhere. Network access is whatever your engine module does.

## What it trusts

- The migration files. Whoever can change them on the branch you deploy can run any SQL the deploy login may run. Protect the branch (review before merge) and give the deploy login the least privilege that works: it needs to change schema in its own catalogs, not to administer the server.
- The engine module and the config file. Both are code or code-like input from your repository. `--engine-module` imports and runs a module, so never take its path from untrusted input.

## What it enforces

- Applied files are immutable: a changed fingerprint stops the run before any file executes.
- One transaction per file, ledger row included. A failed file leaves no ledger row and stops the run.
- Names from the config (`engine`, `catalogs`, `kindOrder`) must be plain directory names, so they cannot point outside `root`. The ledger table name is restricted to letters, digits and underscore.
- `check` rejects statements you list in `forbidden` (for example `DROP TABLE` in `schema`). This is a lint to catch mistakes in review, not a sandbox: a determined author can write SQL that avoids a pattern.

## Secrets

- Connection details come from environment variables read by your engine module. The config file holds no secrets, and `engineOptions` must not either.
- Logs go through the Shipseat redaction. The package logs file keys, catalog names, fingerprints and database error messages. A database error message may echo part of a statement; keep secrets out of migration files, and use parameters or a secret store for data that is sensitive.

## Reporting

Report a vulnerability privately, as described in [`SECURITY.md`](../../SECURITY.md), rather than in a public issue.
