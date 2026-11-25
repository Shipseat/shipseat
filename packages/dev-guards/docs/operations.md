# Operations: dev-guards

- **Resources:** each hook is a short Node process (about 40-80 ms start). No daemon, nothing runs when idle. `guard-git` and `guard-push` run `git rev-parse --abbrev-ref HEAD` (5 s timeout) only when the command mentions `push` or `rebase`. Memory is a few tens of MB per invocation. Disk: `.dev-guards/state.json`, a few KB, capped at 100 sessions.
- **Cost:** none. No API calls, no network, no accounts.
- **Logs:** hooks write one JSON log line to stderr per block or warning (and one per recorded test run); allowed commands write nothing. Claude Code shows stderr of a blocking hook to the agent. Commands (`install`, `mcp-config`, `check`) log to stdout; pass `--pretty` for readable output. Nothing is written to a log file by default, so retention is whatever the calling tool keeps.
- **Backup and restore:** the only state is `.dev-guards/state.json` (per-session failure counts). It is disposable: deleting it resets every counter. Settings entries live in `.claude/settings.json` and `.mcp.json`, which belong in version control. Keep `.dev-guards/` out of version control.
- **Failure modes:**
  - Malformed stdin, an invalid `dev-guards.config.json`, or any unexpected error inside a hook: exit 0 (allow) plus a warning line (`hook.input.invalid`, `hook.config.invalid`, `hook.error`). The tool is never bricked, but protection is off until fixed; watch for those events.
  - Unreadable `state.json`: `guard-push` allows with a `state.unreadable` warning; `record-result` replaces the file (`state.reset` warning).
  - Two hook processes writing state at the same instant can lose one update (last writer wins). The effect is a count off by one.
  - `git` missing or not a repository: the checked-out branch is unknown. A force push with no branch named is then blocked; plain pushes are allowed.
  - The tokenizer is not a full shell. Commands built from variables, aliases, scripts, `xargs`, or other tools that call git are not seen. Treat the hooks as a seatbelt and keep server-side branch protection on.
  - A moved or deleted package directory breaks the relative hook path; Claude Code reports a failing hook. Rerun `install --hooks ...` to repair the path.
- **Platforms:** Node code, tested on Linux, macOS and Windows. Hook commands are written as `node <relative path>` with forward slashes, which works in every shell Claude Code uses. No Docker.
