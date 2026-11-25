# @shipseat/ci-guardrails

Small, provider-neutral guardrails for CI: workflow-file checks, an alarm when the default branch goes red (and recovery when it goes green), cancelling superseded runs, and a registry of health monitors.

> Status: `reference`. See `shipseat-plugin.json` for the role and the platforms it is tested on.

Read this first: no real CI status source ships. `branch-watch` works out of the box only with the bundled observation file and the in-memory providers. A real source is a small function you write; see "Writing a real status source" below. Workflow checks, `plan-cancel` and monitors need no provider.

## The problem

CI configuration drifts: jobs without timeouts, workflows without a permissions block, actions pinned to a movable tag. A red default branch goes unnoticed for days. Pushes pile up stale runs that burn minutes. Nobody can say which health monitors exist, who owns them, or where the runbook is.

## What it does

| Command | What |
|---|---|
| `check-workflows <dir>` | Checks workflow files against six rules, plus `unparsed` for files it cannot read. Exits 1 on any error-severity violation. |
| `branch-watch` | Turns a CI status observation into an alert: opens one labelled work item when the default branch fails, updates it on further failures, closes it on recovery, and notifies. Idempotent. |
| `plan-cancel` | Prints the in-progress or queued runs that a newer run on the same workflow and branch supersedes. Cancels only with `--execute`. |
| `monitors validate\|list\|probe` | A JSON registry of http and heartbeat monitors with owner role and runbook. `probe` runs each once. |

No YAML dependency: a small parser handles the subset CI files use (mappings, sequences, scalars, block scalars `|` and `>`, comments, quoted strings, flow sequences of scalars). Anchors, aliases, tags, merge keys, complex keys, flow mappings, multi-line flow or quoted scalars, multiple documents and tab indentation are reported as `unparsed` with the line, and the file is not checked. It never guesses. By default `unparsed` is an error and fails the run. To make it a warning, set `rules.unparsed.severity` to `warn` in the config (or `rules.unparsed.enabled` to `false` to hide it).

### Workflow rules

Five rules are active by default: `concurrency-required` stays off until `workflowPatterns` is set, so it checks nothing until you name workflows.

Every rule has `enabled` and `severity` (`error` or `warn`). A violation carries file, line and rule id.

| Rule | Checks | Parameters |
|---|---|---|
| `timeout-required` | Every job (except reusable-workflow calls) has `timeout-minutes`, positive and not above the maximum. Expressions pass. | `maxMinutes` (60) |
| `permissions-required` | A top-level `permissions` block, or one on every job. `write-all` is rejected anywhere. | |
| `pinned-actions` | `uses:` refs are a full 40-character commit SHA. Local `./` actions pass. `docker://` needs a `sha256` digest. | `allowTagOwners` (none) |
| `concurrency-required` | Workflows whose `name` matches a pattern (`*` wildcard) have `concurrency` at the top or on every job. | `workflowPatterns` (none: rule inactive) |
| `no-secrets-in-run` | No `${{ secrets.* }}` inside a `run:` value. Pass it through `env:`. | |
| `forbid-pull-request-target-checkout` | With a `pull_request_target` trigger, no checkout of the pull request head (`ref` or `repository`), and no `gh pr checkout`. | `checkoutActions` (`actions/checkout`) |
| `unparsed` | Reports files using unsupported YAML. | |

## Quick start

From the repository root (`shipseat`). `install.mjs` writes `ci-guardrails.config.json` in the current folder, so run it from the project where you want that file. `--dry-run` lists every change first and writes nothing.

```
node packages/ci-guardrails/install.mjs --dry-run   # lists every change it would make
node packages/ci-guardrails/install.mjs             # writes ci-guardrails.config.json if missing, runs the example
```

Needs Node 22 or newer. Node code is written to run on Windows, macOS and Linux.

## Example

From the repository root (`shipseat`), against the bundled example data:

```
node packages/ci-guardrails/src/main.mjs

node packages/ci-guardrails/src/cmd/check-workflows.mjs packages/ci-guardrails/examples/workflows \
  --config packages/ci-guardrails/examples/ci-guardrails.config.json

node packages/ci-guardrails/src/cmd/branch-watch.mjs \
  --observation-file packages/ci-guardrails/examples/observation-red.json \
  --providers packages/ci-guardrails/examples/providers.mjs

node packages/ci-guardrails/src/cmd/plan-cancel.mjs --runs-file packages/ci-guardrails/examples/runs.json \
  --config packages/ci-guardrails/examples/ci-guardrails.config.json

node packages/ci-guardrails/src/cmd/monitors.mjs validate --file packages/ci-guardrails/examples/monitors.json
```

Under the hub CLI the same commands are `shipseat run ci-guardrails <command> -- <args>`. The CLI is described in the root `README.md`; arguments for the plugin go after `--`.

The first command runs everything with in-memory providers: five workflow violations, an alarm that opens one item, a replay that changes nothing, a recovery that closes the item, and a plan that supersedes runs 1 and 2.

### branch-watch

```
branch-watch --observation-file <file> --providers <module> [--config <file>]
```

- `--observation-file`: JSON `{ "branch", "sha", "conclusion": "success|failure|cancelled|pending", "url" }`.
- `--providers`: a module exporting `createProviders({ config, log })` that returns `{ workTracker, notifier, statusStore }`, implementations of the hub ports. See `examples/providers.mjs`.

State machine: `green` becomes `red` after `failuresToAlarm` consecutive failures of the default branch, and `red` becomes `green` after `successesToRecover` consecutive successes. Observations for other branches, and `cancelled` or `pending` conclusions, change nothing. Replaying the same sha and conclusion changes nothing. The alert is found by label before anything is created, so it is never duplicated, even if the stored state is lost.

`evaluate(prevState, observation, config) -> { state, actions[] }` is exported and pure, with actions `open-alert`, `update-alert` and `close-alert`.

### Writing a real status source

A status source is an async function returning one observation. `runBranchWatch({ getObservation, workTracker, notifier, statusStore, config, log })` takes it directly, so a real source is a few lines around your CI provider's API:

```js
import { runBranchWatch } from '@shipseat/ci-guardrails';

async function getObservation() {
  const run = await fetchLatestRunOnDefaultBranch(); // your CI provider call, token from an environment variable
  return { branch: run.branch, sha: run.sha, conclusion: run.finished ? run.result : 'pending', url: run.url };
}
await runBranchWatch({ getObservation, workTracker, notifier, statusStore, config, log });
```

Map your provider's states onto the four conclusions. Pick the latest finished run on the default branch; return `pending` while it is running.

### plan-cancel

```
plan-cancel --runs-file <file> [--execute --cancel-module <module>] [--config <file>]
```

Runs are `[{ id, workflow, branch, sha, startedAt, status }]`. Only `in_progress` and `queued` runs are candidates. In each workflow+branch group all candidates except the newest candidate (by `startedAt`, ties by higher id) are superseded. The default branch and `protectedBranches` are never cancelled, nor groups matched by `neverCancel`. `--execute` calls `cancelRun(id)` exported by the module; a failure on one run is logged and the rest still run, then the exit code is 1.

### monitors

`monitors.json`:

```json
{
  "monitors": [
    { "id": "shop-storefront", "kind": "http", "url": "https://shop.example.test/health", "expectStatus": 200, "intervalSeconds": 60, "timeoutMs": 5000, "owner": "storefront-oncall", "runbook": "docs/runbooks/storefront.md" },
    { "id": "nightly-order-export", "kind": "heartbeat", "intervalSeconds": 86400, "owner": "data-team", "runbook": "https://wiki.example.test/runbooks/order-export" }
  ]
}
```

- `validate`: schema, unique ids, interval and timeout bounds, no credentials in URLs (user info, or query parameters named like a token or key), `owner` is a role and not an address.
- `list`: one log line per monitor.
- `probe`: runs every monitor once. http monitors use `fetch` with a timeout and never follow a redirect to another host. Heartbeat monitors read the heartbeat file (`{ "<id>": "<ISO timestamp>" }`, written by whatever job should report in) and fail when the last timestamp is older than `intervalSeconds` plus the grace period, or missing. Logs `probe.ok` or `probe.fail` per monitor; exit 1 if any failed.

## Configuration

`ci-guardrails.config.json` in the working directory, or `--config <file>`. Everything has a default; unknown keys are rejected.

| Setting | Default | Meaning |
|---|---|---|
| `defaultBranch` | `main` | Branch watched by `branch-watch`; never cancelled by `plan-cancel`. Set it if your default branch has another name |
| `protectedBranches` | `[]` | More branches that are never cancelled |
| `rules.<id>.enabled` | `true` | Switch a rule off |
| `rules.<id>.severity` | `error` | `error` fails the run, `warn` only reports |
| `rules.timeout-required.maxMinutes` | `60` | Largest allowed `timeout-minutes` |
| `rules.pinned-actions.allowTagOwners` | `[]` | Owners (for example `actions`) whose actions may use a tag |
| `rules.concurrency-required.workflowPatterns` | `[]` | Workflow name patterns that need `concurrency` |
| `rules.forbid-pull-request-target-checkout.checkoutActions` | `["actions/checkout"]` | Actions treated as a checkout |
| `alert.label` | `ci-red` | Label of the single open alert item |
| `alert.titleTemplate` | `Default branch {branch} is failing at {shortSha}` | Placeholders: `{branch} {sha} {shortSha} {conclusion} {url}` |
| `alert.channel` | `ci-alerts` | Notifier channel |
| `failuresToAlarm` | `1` | Consecutive failures before the alarm |
| `successesToRecover` | `1` | Consecutive successes before recovery |
| `stateKey` | `ci-guardrails/branch-watch` | Key in the status store |
| `neverCancel` | `[]` | Workflow names, or `{ "workflow", "branch" }`, never cancelled |
| `monitors.file` | `monitors.json` | Registry path |
| `monitors.heartbeatFile` | `heartbeats.json` | Last-seen timestamps for heartbeat monitors |
| `monitors.intervalMinSeconds` / `intervalMaxSeconds` | `10` / `86400` | Allowed `intervalSeconds` |
| `monitors.timeoutMinMs` / `timeoutMaxMs` | `100` / `120000` | Allowed `timeoutMs` |
| `monitors.heartbeatGraceSeconds` | `60` | Added to a heartbeat monitor's interval |
| `monitors.maxRedirects` | `3` | Same-host redirects followed by `probe` |

## How it fits

Runs under `shipseat run ci-guardrails example`. `branch-watch` needs the `workTracker` (`listItems`, `createItem`, `updateItem`, `addComment`), `notifier` and `statusStore` ports; see `requires` in `shipseat-plugin.json`. Everything else needs no provider. All output is Shipseat log lines (`workflow.violation`, `probe.ok`, `probe.fail`, `branch-watch.*`, `plan-cancel.*`).

## Upgrade and uninstall

`install.mjs` writes at most one file, `ci-guardrails.config.json` in the current directory, and never overwrites it. Uninstall: delete that file. State lives only in your `statusStore` (key `stateKey`) and your tracker (items with the alert label); remove them if you want a clean slate. Upgrading needs no migration: the state is a small JSON document and unknown fields are ignored.

## More

- [`docs/operations.md`](docs/operations.md)
- [`SECURITY-MODEL.md`](SECURITY-MODEL.md)
