# Operations: night-train

- **Resources:** idle cost is zero; the package has no daemon. During a run it holds one Node process plus the worker and verify commands, which are the real cost. A run's own state is one lock file and one temporary directory (task and report files, a few KB) removed at the end. Worker and verify output is captured in memory up to 64 KB each.
- **Cost:** no API calls of its own beyond the providers you plug in: a handful of tracker, source host and chat calls per run. The worker may call a model or other paid services; that cost, and any quota it uses, is the worker's. Use `getQuota` and `maxQuotaPercent` to stop before a quota runs out. With the defaults (one item per run, three attempts per item) the worst case per item is three worker runs.
- **Logs:** about 10 to 25 JSON lines per run (gates, claim, branch, worker, verify, deliver, end), under the component `night-train.<command>` in `night-train.jsonl` inside `SHIPSEAT_LOG_DIR` when set. A run started every few minutes that skips at a gate writes 2 to 4 lines each time. Retention is the log directory's policy. Events: `night-train.gate` (skip reason), `night-train.claim.ok`, `night-train.claim.conflict`, `night-train.worker.*`, `night-train.verify.*`, `night-train.deliver.*`, `night-train.attempt.fail`, `night-train.lock.takeover`, `night-train.run.end`.
- **Status documents:** in the status store, `<statusKey>/lastRun` (id, start and end time, outcome, item id, items, reason) and `<statusKey>/item/<id>` (attempt count and a history of stage, error line, notes and branch per attempt). `status` prints the first.
- **Backup and restore:** nothing to back up in the package. The attempt history lives in the status store; if it is lost, an item simply starts counting attempts from zero. The lock file is disposable: delete it to clear a stuck lock.
- **Failure modes:**
  - Worker fails or times out: counted as an attempt, claim released, run ends with exit 1. After `maxAttempts` the item is `needs-human` with a comment.
  - Verify is red: same as a failed attempt; nothing is delivered.
  - Run process killed (reboot, power): the lock file stays until `lockStaleSeconds` passes, then the next run takes it over and logs `night-train.lock.takeover`. The item stays `claimed`; give it back with `release <item>`.
  - Tracker, source host or review provider down: the run fails at that step, counts as a failed attempt if it happened after the claim, and ends. Provider errors are logged with the failing step.
  - Notifier down: logged as `night-train.notify.fail`, run unaffected.
  - Status store down: exit 1 and `night-train.status.fail`; the delivery itself is not undone.
  - Change opened but a later step failed (for example the item update): the attempt counts as failed and a later attempt opens a new change on a new branch. Close the stray change by hand.
  - Worker that ignores the report schema: failed attempt with the schema error line.
- **Kill switch:** create the file named by `stopFile`.
- **Platforms:** Node code, tested on Linux, macOS and Windows. The worker timeout kills the whole process tree (a process group on Linux and macOS, `taskkill /T` on Windows). Use real executables in `worker.command` and `verifyCommands` (for example `node`, not a `.cmd` shim): there is no shell.
