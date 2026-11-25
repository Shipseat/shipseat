# Operations: db-safe-access

- **Resources:** idle cost is zero (no daemon). A run uses one Node process and, by default, one database connection slot at a time (`maxConcurrent: 1`). Memory is bounded by `maxRows` times the row size, times the number of queries in one checks file (results are written once at the end).
- **Cost:** no API calls and no compute beyond the queries you allow. Database load is bounded by `maxRows`, `timeoutMs` and `maxConcurrent`. The `blocking` command makes one lightweight engine call per poll.
- **Logs:** one JSON line per event in the Shipseat log format. A checks file with N queries writes about N + 6 lines. Each attempt writes exactly one `query.allow` or `query.deny` line carrying the sha256 of the SQL, never the SQL text unless `logSql` is `true`. Under `shipseat run`, lines also go to `<logDir>/db-safe-access.jsonl`. Retention is yours to set; the lines hold no credentials and no row data.
- **Backup and restore:** the package keeps no state of its own. Files it writes: results files (`<resultsDir>/<name>.<timestamp>.json`) and snapshot files. Results files can contain row data from the database, so treat the results folder like the data it came from. Back up snapshots if you diff against them later; results files can be deleted at any time.
- **Failure modes:**
  - Kill switch on (file exists or env var is `1`): every query is refused before the engine is touched. Remove the file or unset the variable to resume. Under `shipseat run`, a custom `killSwitchEnv` that is not listed under `env` in `shipseat.config.json` also refuses every query, with a message naming the variable.
  - Query too slow: aborted at `timeoutMs`; recorded as an error for that query, the rest of the checks file still runs.
  - All slots busy: a caller waits up to `queueTimeoutMs`, then fails with a queue-timeout error naming the limit.
  - Database unreachable: each query fails with the engine's error (credentials redacted); the results file is still written so the agent sees the failure.
  - Checks file refused: nothing runs, no results file is written, each offending query id and rule is logged.
  - The concurrency limit is per process. Two processes at once can each run `maxConcurrent` queries; use the database user's own limits (connection cap, resource governor) for a hard fleet-wide ceiling.
- **Platforms:** pure Node 22, no native code, no Docker. Tested on Linux, macOS and Windows.
