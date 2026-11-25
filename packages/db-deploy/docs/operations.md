# Operations: db-deploy

- **Resources:** a short-lived Node process. Idle: nothing runs. A run reads the migration files once (a few MB at most) and holds them in memory; CPU is negligible next to the time the database spends on the SQL. Disk: none, except the optional demo `stateFile` of the memory engine.
- **Cost:** no API calls and no accounts. The only cost is database time to run your migrations, plus one ledger read per catalog per run.
- **Logs:** one JSON line per event through `@shipseat/log`. A normal run is about 5 lines plus 2 per applied file and 1 per skipped file; a problem adds one `db-deploy.problem` line each. With `SHIPSEAT_LOG_DIR` set, lines are appended to `db-deploy.jsonl` there; retention is yours to set (default: none, rotate with your usual log tooling). Logs hold file keys, catalog names and fingerprints, never SQL text or connection settings.
- **Backup and restore:** the state is the ledger table inside each database. It is backed up and restored with the database, so a restore returns the ledger and the data to the same point. Back up before running `apply` against production, as for any schema change. After a restore, run `verify` to compare the ledger with the files; files newer than the restore point show as "on disk, not applied yet" and apply normally.
- **Failure modes:**
  - A file fails: its transaction rolls back, no ledger row is written, the run stops, the error names catalog, file and the database message. Fix the file (it was never ledgered, so editing it is allowed) and rerun. Caveat: some databases cannot roll back certain statements inside a transaction (for example creating a database, or some index operations); an engine for such a database must document how it handles them.
  - A file was edited after apply: every run refuses, naming both fingerprints. Revert the edit and add a new numbered file.
  - A ledgered file is missing: refused unless `--allow-missing`.
  - The database is unreachable: the engine throws before any file runs; nothing changes.
  - The process is killed mid-file: the open transaction rolls back on the database side; rerun.
  - Two runs at the same time against one catalog are not coordinated by this package. Serialise them in your pipeline (one job per environment), or have your engine take a database lock inside `applyFile`.
  - A failure in one catalog stops the whole run, including catalogs not yet reached, because a half-deployed environment is worse than a stopped one.
- **Platforms:** Node 22 or newer on Linux, macOS and Windows. No Docker. Paths use `node:path`, so both slash styles work in the config.
