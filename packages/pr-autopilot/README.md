# @shipseat/pr-autopilot

A bounded loop that takes an open change through checks, review and, only if you allow it, merge. Safe by default: it never merges unless told to.

> Status: `reference`. See `shipseat-plugin.json` for the role and the platforms it is tested on.

## The problem

Changes sit waiting for a green check, a review or a small fix, and people become the polling loop. An unattended loop that merges is dangerous, so every step it takes must be bounded, attributed and reversible.

## What it does

For each change it observes, it decides the next step with a pure state machine and runs it through ports:

- Checks failing: run your fixer, up to `maxFixAttempts` times. After that the change is labelled `needs-human`, a notification goes out, and the loop stops for that change. There is no extra try.
- Checks passing and no review for this exact head commit: ask for a review (a label and a notification).
- Approval for this exact head commit: label the change `ready-to-merge` and notify. It merges only when `autoMerge` is `true` and every merge gate passes. With the default `autoMerge: false` a human merges.
- A review that requests changes counts as a failed attempt and runs the fixer.
- Draft changes and changes labelled `hold` are skipped.

Reviews are bound to a head sha. An approval recorded for an older sha is ignored, and any new push resets the review state.

Separate identities are labels only: `authorIdentity`, `reviewerIdentity`, `mergerIdentity`. Credentials stay inside your providers. Config validation fails if `autoMerge` is true and the reviewer identity equals the author identity, and approvals from the author identity never count.

The fixer is a command you configure: an executable, fixed arguments, a timeout and an environment allowlist. The package contains no vendor or model code.

## Quick start

### Before you start

- Node 22 or newer.
- Run `npm install` once at the repository root.
- Commands are shown as `node src/cmd/<name>.mjs ...`, run from the package directory, `packages/pr-autopilot`.
- `shipseat run pr-autopilot <command> -- <args>` runs the same commands, in the folder you start it from, so relative paths mean the same as with `node`. After the root `npm install`, `npx shipseat` works anywhere inside the repository: it uses the nearest `shipseat.config.json`, which is the one at the repository root unless you add your own (see the root `README.md`).
- Add `--pretty` to the `shipseat` command for readable output: `npx shipseat --pretty run pr-autopilot example`. Only `shipseat` accepts it. The package commands reject it as an unknown option.
- `node install.mjs` writes `pr-autopilot.config.json` into the current directory, only if it is missing. Its own run of the example uses in-memory providers.
- Terms. A *change* is a pull request or merge request. The *head sha* is the id of the newest commit on the change; a review counts only for the head sha it was given on. A *port* is a named interface from `@shipseat/hub` (for example `changeReview`) that your provider implements. The *observer* is a small object you supply that reports each change's check status and changed files, because the change port has no call for them. The *fixer* is a command you configure that tries to repair a change whose checks fail. `needs-human` is a label and a phase: the loop has stopped and a person must act.

### Install and run the example

Run from the repository root, or from any folder where you want the starter config, with the path to this package: `install.mjs` writes into the current folder.

```
node packages/pr-autopilot/install.mjs --dry-run   # lists every change it would make
node packages/pr-autopilot/install.mjs             # writes a starter config (autoMerge off) and runs the example
```

Dry run is the default for `step` and `watch`. Nothing changes until you add `--execute`.

## Example

The bundled example uses in-memory providers, so it runs with no network or accounts:

```
node src/main.mjs
```

The CLI form is `npx shipseat run pr-autopilot example`.

It walks one change through a failing check, the fixer, a review request and an approval twice: with `autoMerge` off (ends at `ready-to-merge`, not merged) and on (merged).

To try the commands, use the example providers module. It seeds change `1` with failing checks. State lives in memory, so each command starts fresh. All of these run from `packages/pr-autopilot`:

```
node src/cmd/check.mjs   --config examples/pr-autopilot.config.json
node src/cmd/step.mjs 1  --providers examples/providers.mjs --config examples/pr-autopilot.config.json
node src/cmd/explain.mjs 1 --providers examples/providers.mjs --config examples/pr-autopilot.config.json
node src/cmd/watch.mjs --once --providers examples/providers.mjs --config examples/pr-autopilot.config.json
node src/cmd/status.mjs  --providers examples/providers.mjs --config examples/pr-autopilot.config.json
```

With the CLI, each line is `npx shipseat run pr-autopilot <command> -- <the same arguments>`.

`watch --once` lists the changes labelled `autopilot` (the `watchLabel`) and runs one step for each. Without `--once` it repeats every `intervalSeconds`.

`status` on fresh state prints `no change has stored state under pr-autopilot/`. That is expected: with the example providers every command starts with empty state, and a dry run stores nothing. With a persistent `statusStore` it lists each change's phase and fix attempts.

### Commands

| Command | What it does |
|---|---|
| `step <id>` | Observe one change, decide, print the plan. Executes only with `--execute`. |
| `watch` | Loop over the changes the observer lists for `watchLabel`, every `intervalSeconds`. `--once` runs one cycle. Dry run unless `--execute`. |
| `status [<id>]` | Print the persisted state of one change, or of all changes under `stateKey`. |
| `explain <id>` | Say what phase the change would be in and every reason it is not auto-mergeable. |
| `check` | Validate the config, the identities and the kill switch path. With `--providers`, also check the provider module. |

All commands take `--config <file>` (default `./pr-autopilot.config.json`, else built-in defaults) and, except `check`, `--providers <module>`.

### Providers module

`--providers` names an ES module that exports `createProviders({ config, log })` and returns:

| Key | Needed | What it is |
|---|---|---|
| `changeReview` | yes | `changeReview` port from `@shipseat/hub`. Add `merge` only if the provider can really merge. |
| `notifier` | yes | `notifier` port. |
| `statusStore` | yes | `statusStore` port. Must reject a write with a stale version by throwing a provider error with kind `conflict` or `stale`; the loop accepts either. |
| `observer` | yes | `{ getSignals(id, change) -> { checks: 'pending'\|'passing'\|'failing', files: string[], mergeable?: boolean, workItemId?: string }, listChanges({ label }) -> id[] }`. The change port has no check status or file list, so this small object supplies them. |
| `workTracker` | no | `workTracker` port. When present and the observer returns `workItemId`, a give-up adds a comment to that item. |

## Configuration

Unknown keys are rejected. Every error names the key.

| Setting | Default | Meaning |
|---|---|---|
| `autoMerge` | `false` | Merge when every gate passes. Off: the loop ends at `ready-to-merge`. |
| `maxFixAttempts` | `3` | Failures handled by the fixer before `needs-human`. Integer from 0 to 20. |
| `requiredApprovals` | `1` | Distinct approvers needed on the current head. |
| `authorIdentity` | `author` | Label for the account that wrote the change. Its approvals never count. |
| `reviewerIdentity` | `reviewer` | Label for the reviewing account. Must differ from the author when `autoMerge` is true. |
| `mergerIdentity` | `merger` | Label passed to `merge` as `identity`. |
| `fixer.command` | `null` | Executable to run. `null` means no fixer: a failure goes straight to `needs-human`. No shell is used, so on Windows give an `.exe` such as `node`, not a `.cmd` or `.bat` file. |
| `fixer.args` | `[]` | Fixed arguments. Never passed through a shell. |
| `fixer.timeoutMs` | `600000` | Kill the fixer after this long. Counts as a failed attempt. |
| `fixer.env` | `["PATH","SystemRoot"]` | The only environment variable names copied to the fixer. |
| `mergeBranches` | `["main"]` | Base branches the loop may merge into. |
| `denyPaths` | `[".github/**"]` | File globs that always need a human. `*` stays in one directory, `**` crosses. |
| `holdLabel` | `hold` | Changes with this label are skipped. |
| `needsHumanLabel` | `needs-human` | Set when the loop gives up. |
| `readyLabel` | `ready-to-merge` | Set when approved. |
| `reviewLabel` | `needs-review` | Set when a review is requested. |
| `watchLabel` | `autopilot` | Passed to `observer.listChanges` by `watch`. |
| `stopFile` | `pr-autopilot.stop` | Kill switch: when this file exists, no action is executed. |
| `stateKey` | `pr-autopilot` | State is stored under `<stateKey>/<change id>`. |
| `channel` | `pr-autopilot` | Channel passed to the notifier. |
| `intervalSeconds` | `60` | Pause between `watch` cycles. Integer from 1 to 86400. |

The fixer also receives `PR_AUTOPILOT_CHANGE`, `PR_AUTOPILOT_SHA` and `PR_AUTOPILOT_REASON`, set by the loop.

## Merge gate

All of these must hold for an automatic merge: `autoMerge` true; the provider has `merge`; checks passing on the current sha; at least `requiredApprovals` approvals for the current sha from reviewers other than the author identity; no `hold` label; the base branch is in `mergeBranches`; no changed file matches `denyPaths`; not a draft; no conflicts; no outstanding request for changes. If any gate fails the change stays `ready-to-merge` and the reason is logged. Run `explain` to see it.

## What can go wrong with auto-merge on

Auto-merge is off by default because a merge cannot be asked to wait. With it on, a wrong check result, an approval from a careless or compromised reviewer account, a fixer that weakens a test, or a bad `denyPaths` list ends in code on your main branch with nobody looking. The loop narrows the risk (head-bound approvals, separate identities, a bounded fixer, deny paths, a kill switch) but does not remove it.

**Branch protection on the server is still required. This loop is not a security boundary.** Required checks, required reviews and restricted push rights on the server are what actually protect the branch.

## How it fits

Runs under `shipseat run pr-autopilot <command>`. Needs `changeReview`, `notifier` and `statusStore`; `workTracker` is optional. Logs follow the Shipseat log contract, one `autopilot.*` event per decision and action, each with the change id and head sha. See [`SECURITY-MODEL.md`](SECURITY-MODEL.md) and [`docs/operations.md`](docs/operations.md).

## Upgrade and uninstall

`install.mjs` writes `pr-autopilot.config.json` in the current directory if it is missing and runs the example. Rerunning changes nothing and says so. To uninstall, delete that file and any `stopFile`, and remove stored state with your status store's own tools (keys under `<stateKey>/`). Labels the loop added stay on the changes until someone removes them.
