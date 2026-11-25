# Operations: review-panel

- **Resources:** a short-lived Node process per command. Memory is a few times the diff size (default cap 200000 bytes); CPU is negligible because the work is waiting for model replies. No daemon, no database, no disk state other than logs.
- **Cost:** one model call per reviewer per run, plus up to `repairAttempts` more per reviewer and one more per reviewer with `onUnavailable: "retry-then-block"`. Input is roughly the diff size (a 200000 byte diff is on the order of 50000 tokens per reviewer); output is a short JSON object. Multiply by your vendor prices and your changes per day. The size cap and `timeoutMs` bound the worst case per run: `reviewers x (1 + repairAttempts) x 2` calls at most.
- **Logs:** a handful of lines per run (start, redaction count, one line per reviewer, decision, submit). Typically under 3 KB per run. Written to the Shipseat log directory as `review-panel.jsonl` when `SHIPSEAT_LOG_DIR` is set, otherwise to standard output. Retention is yours to set; nothing in the logs is personal data, and diff text and model output are never logged, only counts, ids and shas.
- **Backup and restore:** the package keeps no state. Back up `review-panel.config.json`, your providers module, and your prompt file with your normal source control. Posted reviews live in your `changeReview` provider.
- **Failure modes:**
  - A vendor is down or slow: that reviewer is `unavailable` after `timeoutMs`; by default the decision is `block`. Choose `ignore` only if you accept deciding with fewer reviewers, `retry-then-block` for flaky vendors.
  - A reviewer returns malformed output: one repair retry, then `unavailable`.
  - The diff is over `maxDiffBytes`: `needs-human`, no reviewer is called, nothing is truncated.
  - The change moved while reviewers worked: `submit` posts nothing and exits 4; rerun on the new head.
  - The `changeReview` provider fails for another reason: the error is raised and logged with the change id; nothing is retried automatically, rerun the command.
  - Bad config or a missing provider: the command stops before any model call and names the key or reviewer. Run `check` after every config change.
- **Rerunning:** every command can be run again. `review`, `check` and `rules` change nothing. `submit` posts a new review each time it succeeds; run it once per head sha, or use `--dry-run` first.
- **Platforms:** tested on Linux, macOS, Windows for Node code. No Docker, no shell, no native code.
