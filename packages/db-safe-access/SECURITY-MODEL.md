# Security model: db-safe-access

## What this package does that needs trust

- It sends SQL that an automated agent wrote to a database, through a human-run command.
- It writes files: results files and schema snapshots, under folders you configure.
- It loads an engine module you point it at (`--engine-module`) and runs that code in-process.

## The boundaries, in order of strength

1. **The database user (the real boundary).** Connect with a user that can only read, only the schemas you want shared, with a statement timeout and a connection limit set on the user itself. If the guard has a bug, this is what stops a write. The guard is defence in depth and is not a replacement for database permissions.
2. **The human in the loop.** The agent never has credentials and never runs `run-checks`. A person reads the checks file (including its `purpose`) before running it.
3. **The guard.** One statement, SELECT or WITH ... SELECT only, deny list on words outside strings, comments and quoted identifiers, executable and hint comments refused, row cap, time limit, concurrency limit.
4. **The kill switch.** A file or environment variable that refuses every query at once.
5. **The audit log.** One line per attempt, with a hash of the SQL.

## Known limits of the guard

- It is a tokenizer and a word list, not a SQL parser. It cannot know what a function does: a function that writes (or sleeps, or reads files) and is not on the deny list will pass. Add such names to `denyKeywords`, and revoke execute rights on them in the database.
- Dialect differences: backslash escapes inside strings (some dialects) are not interpreted. A mis-tokenized string only makes the guard stricter (more words are seen), but unusual dialect syntax can still surprise it. Block comments nest (as in several dialects); `/*!` and `/*+` comments are refused outright.
- The default deny list will refuse a legitimate query that uses a listed word as a bare identifier (for example a column named `comment`). Write it as a quoted identifier instead.
- `denyKeywords` in the config adds to the defaults. The defaults cannot be removed from config.
- The concurrency limit is in-process only.
- Results files hold real row data. Select aggregates, not personal data, and keep the results folder with the same care as the database.

## Secrets

Credentials come from environment variables read by the engine module, which documents its own variable names. They are never in the config file, the checks file, the results file or the logs. Log lines pass through the Shipseat redaction before they are written; error messages in results files are redacted the same way.

## What the package never does

- It never opens a connection by itself: the engine module does.
- It never builds SQL from input; it only passes through the exact string it validated.
- It never runs a shell. Commands are plain Node entry points.
