# @shipseat/night-train

An unattended work loop: claim one item from the tracker, run a configured worker on it, deliver the result as a change for human review, record the outcome, stop cleanly.

> Status: `reference`. Node code, tested on Windows, macOS and Linux.

**Warning: this runs code on your machine, unattended.** What the worker can read, write, install or delete is your responsibility. Run it in a disposable checkout or a container, with credentials that can only do what the job needs. See [`SECURITY-MODEL.md`](SECURITY-MODEL.md).

## The problem

Overnight automation is useful only if it is bounded. Without limits it loops on one failure, runs two copies at once, burns the quota, or leaves half-finished work behind.

## What it does

Each run does at most one unit of work (configurable) and then ends:

1. Passes the gates, in order: kill switch file, time window (UTC, may wrap midnight), lock file, quota, base branch and working tree, a claimable item. A blocked gate is a clean skip: exit 0, a reason in the log and in the status document.
2. Claims the item with the tracker's `atomic-claim` capability. A lost claim ends the run quietly.
3. Creates a work branch from a template.
4. Runs your worker command in a temporary directory with a timeout and an allowlisted environment. The worker reads a JSON task file and writes a JSON report file. Both are validated.
5. Runs your verify commands. Any non-zero exit is a failed attempt. Nothing is delivered on red.
6. Commits the reported files to the work branch through `sourceControl`, opens a change through `changeReview`, labels it, comments the item with the link, moves the item to `delivered` and notifies. A human reviews every delivered change. Nothing merges, and the base branch is never written.
7. On failure it counts the attempt, releases the claim while attempts remain, and after `maxAttempts` (default 3) moves the item to `needs-human` with a comment holding what failed, the exact error line, what each attempt tried (from the worker's report) and what to look at next. Then the run ends.
8. Always writes a `lastRun` status document and a log line, including for skips.

Bounds: one unit per run, three attempts per item, a time window, a quota ceiling, one run at a time, a worker timeout, and human review of everything delivered.

## Quick start

### Before you start

- Node 22 or newer.
- Run `npm install` once at the repository root.
- Commands are shown as `node src/cmd/<name>.mjs ...`, run from the package directory, `packages/night-train`.
- `shipseat run night-train <command> -- <args>` runs the same commands, in the folder you start it from, so relative paths mean the same as with `node`. After the root `npm install`, `npx shipseat` works anywhere inside the repository: it uses the nearest `shipseat.config.json`, which is the one at the repository root unless you add your own (see the root `README.md`).
- Add `--pretty` to the `shipseat` command for readable output: `npx shipseat --pretty run night-train example`. Only `shipseat` accepts it. The package commands reject it as an unknown option.
- `node install.mjs` writes `night-train.config.json` into the current directory, only if it is missing. Its own run of the example uses a temporary directory.
- Terms. A *change* is a pull request or merge request. A *work item* is one entry in your tracker. A *port* is a named interface from `@shipseat/hub` (for example `workTracker`) that your provider implements. *Work states* are `open`, `claimed`, `blocked`, `needs-human` and `delivered`. `needs-human` means a person must look at the item before anything else happens to it.

### Install and run the example

Run from the repository root, or from any folder where you want the starter config, with the path to this package: `install.mjs` writes into the current folder.

```
node packages/night-train/install.mjs --dry-run   # lists every change it would make
node packages/night-train/install.mjs             # writes a starter config if none exists, runs the example
```

The installer writes `worker.command` empty. Set it before a real run. The installed config also keeps the default window, 22:00 to 06:00 UTC. Outside that window `run` skips: it exits 0 and writes the reason (`night-train.gate`) to the log. To see why a run skipped, use `plan`; it names the gate that blocks.

### Use the example files

From `packages/night-train`:

```
node src/main.mjs
node src/cmd/check.mjs --config examples/night-train.config.json --providers examples/providers.mjs
node src/cmd/plan.mjs  --config examples/night-train.config.json --providers examples/providers.mjs
node src/cmd/run.mjs   --config examples/night-train.config.json --providers examples/providers.mjs --execute
```

With the CLI the same commands are `npx shipseat run night-train example` and `npx shipseat run night-train plan -- --config examples/night-train.config.json --providers examples/providers.mjs`. A directory with `shipseat.config.json` is required for `shipseat run`; the commands run directly with `node` need none.

Commands:

| Command | What it does |
|---|---|
| `plan` | What would run now and which gate blocks it. No side effects (the lock is only looked at, never taken). |
| `run` | One bounded run. Without `--execute` it is a dry run that behaves like `plan`. |
| `status` | The last run (`lastRun`), whether a lock is held, whether the kill switch is on. |
| `release <item>` | Give back a stuck claim. Does nothing if the item is not claimed. Refuses while a live run holds the lock. |
| `check` | Validates config and providers, the base branch and the repository directory. Exit 1 on any problem. |

Exit codes: 0 for delivered and for every skip, 1 for a failed or refused run, a failed status write or a usage error.

## Providers module

The commands take `--providers <module>`: a file exporting `createProviders({ config, log })` that returns the Shipseat providers and two optional hooks.

| Key | Port or hook | Notes |
|---|---|---|
| `workTracker` | `workTracker` | Needs `atomic-claim`. Without it the run is refused unless `allowUnsafeClaim` is true. |
| `sourceControl` | `sourceControl` | Branches and commits. The base branch is only read. |
| `changeReview` | `changeReview` | Opens and labels the change. `merge` is never called. |
| `notifier` | `notifier` | One-way messages. An outage is logged, never fatal. |
| `statusStore` | `statusStore` | Attempt counts and the `lastRun` document. |
| `getQuota` (optional) | `async () => ({ usedPercent })` | Absent means no quota gate. If it throws, the run skips (fails closed). |
| `checkWorkingTree` (optional) | `async () => ({ clean, detail? })` | The `sourceControl` port has no working-tree call, so this is a hook. Absent means no check. |

## Worker contract

The worker is an executable plus a fixed argument array. No shell is used. In `worker.args`, `{task}`, `{report}`, `{workdir}` and `{cwd}` (the directory you launched night-train from) are replaced with absolute paths. The same paths are in the environment as `NIGHT_TRAIN_TASK` and `NIGHT_TRAIN_REPORT`. The worker runs with the temporary directory as its working directory.

Task file:

```json
{ "item": { "id": "1", "title": "Pack order 1042", "body": "", "labels": ["night-train"] },
  "branch": "night-train/1-1", "attempt": 1,
  "constraints": { "maxAttempts": 3, "timeoutMs": 1800000, "baseBranch": "main", "protectedBranches": ["main"], "repoDir": "/abs/path/to/repo" } }
```

Report file:

```json
{ "outcome": "done", "summary": "Packed the order", "filesChanged": ["notes/order-1.txt"], "attemptNotes": ["Read the order", "Wrote the note"] }
```

The worker edits files under `constraints.repoDir` and lists them in `filesChanged` (paths relative to that directory, text files). The package commits exactly those files to the work branch; a listed path that no longer exists is committed as a delete. A missing, unparseable or invalid report is a failed attempt, as is a non-zero exit, a timeout, `outcome: "failed"`, or `done` with no files.

## Example

From the package directory:

```
node src/main.mjs
```

This runs one full loop with in-memory providers (a made-up shop with one order to pack) and a demo worker in a temporary directory, and prints the log lines. The same pieces for the commands are in `examples/`: `night-train.config.json`, `providers.mjs`, `demo-worker.mjs`. The `run` line in the quick start uses them, from the package directory. The example providers are in memory, so every process starts with a fresh order; with real providers a second run finds nothing to do and says so.

## Configuration

`night-train.config.json`. Every key is optional. Unknown keys are rejected, with the key named. Relative paths resolve against the current directory.

| Setting | Default | Meaning |
|---|---|---|
| `windowStart`, `windowEnd` | `"22:00"`, `"06:00"` | UTC `HH:MM`. May wrap midnight. Both empty = no window. |
| `maxItemsPerRun` | `1` | Items handled per run. Quota is rechecked between items; the first failure ends the run. |
| `maxAttempts` | `3` | Failed attempts per item before `needs-human`. |
| `maxQuotaPercent` | `80` | Skip when `getQuota().usedPercent` is above this. |
| `claimLabel` | `"night-train"` | Only open items with this label are claimed. |
| `owner` | `"night-train"` | Claim owner name. |
| `baseBranch` | `"main"` | Branch the work branch starts from and the change targets. |
| `protectedBranches` | `["main"]` | A work branch with one of these names is refused. |
| `branchTemplate` | `"night-train/{id}-{attempt}"` | Must contain `{id}`. `{attempt}` keeps retries on fresh branches. |
| `repoDir` | `"."` | Directory the worker edits and verify commands run in. |
| `worker.command`, `worker.args` | `""`, `[]` | The worker. Required for `run`. |
| `worker.timeoutMs` | `1800000` | The worker and its child processes are killed after this. |
| `worker.env` | `[]` | Names of environment variables passed to the worker and verify commands, on top of a small base set (`PATH`, `HOME`, `TEMP` and similar). |
| `verifyCommands` | `[]` | List of `{ command, args[], timeoutMs? }`, run in `repoDir` after the worker. |
| `verifyTimeoutMs` | `600000` | Default timeout for a verify command. |
| `lockFile` | `".night-train/run.lock"` | Exclusive lock, created if absent. |
| `lockStaleSeconds` | `14400` | A lock older than this is replaced (and logged). |
| `stopFile` | `".night-train/STOP"` | If this file exists, runs skip. Create it to stop everything. |
| `labels.change` | `["night-train"]` | Labels put on the opened change. |
| `states.delivered`, `states.needsHuman` | `"delivered"`, `"needs-human"` | Tracker states used. Each must be one of the work states: `open`, `claimed`, `blocked`, `needs-human`, `delivered`. |
| `changeLinkTemplate` | `"change {changeId} on branch {branch}"` | Text of the link comment on the item. |
| `statusKey` | `"night-train"` | Prefix of keys in the status store. |
| `notifyChannel` | `"night-train"` | Channel for notifications. |
| `allowUnsafeClaim` | `false` | Allow a tracker without `atomic-claim` (read-then-update with a revision check). Not safe with concurrent runners. |

## How it fits

Runs under `shipseat run night-train <command>`. Needs `workTracker` (with `atomic-claim`), `sourceControl`, `changeReview`, `notifier` and `statusStore`. Logs follow the Shipseat log contract; events are named `night-train.*`. Status documents live in the status store under `<statusKey>/lastRun` and `<statusKey>/item/<id>`.

## Scheduling

The package does not schedule itself. Start `run --execute` from whatever scheduler you use (cron, Task Scheduler, a CI schedule). Starting it more often than needed is harmless: the window, lock and claim make extra starts skip.

## Upgrade and uninstall

`install.mjs` writes only `night-train.config.json` in the current directory, and only if it is missing. A run creates the lock file and removes it at the end. To uninstall, delete the config, `.night-train/` and the package directory. Work branches and changes already delivered stay where they are; close or delete them in your source host.

## More

- [`docs/operations.md`](docs/operations.md)
