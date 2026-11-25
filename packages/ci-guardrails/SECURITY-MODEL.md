# Security model: ci-guardrails

What this package can change, and what it trusts.

## What it writes

| Action | When | Where |
|---|---|---|
| Create, update, comment on, and deliver one work item with the alert label | `branch-watch`, only on a state transition or a new failing commit | Your `workTracker` |
| Send a message | When an alert is opened or closed | Your `notifier` channel |
| Write one JSON document | When the watch state changes | Your `statusStore`, key `stateKey` |
| Cancel CI runs | Only with `plan-cancel --execute` and a cancel module | Your CI provider, through your `cancelRun` |
| Write one config file | `install.mjs`, only if missing | Current directory |

`check-workflows`, `monitors validate|list` and `plan-cancel` without `--execute` are read-only. `monitors probe` only sends GET requests to URLs in your registry.

## What it runs

No shell, no spawned programs. Two options load a JavaScript module you name on the command line and execute it in the same process: `--providers` and `--cancel-module`. Only point them at code you control. Nothing is loaded from the workflow files, the registry, the observation file or the runs file; those are parsed as data.

## What it trusts and does not

- Workflow files, observation files, runs files and the monitor registry are untrusted data. They are parsed, validated, and rejected with a message naming the file and field. The YAML parser never evaluates anything.
- The status source and providers you inject are trusted; their output is validated (`observation` shape and conclusion) before use.
- `probe` never follows a redirect to another host or from one protocol to another, so a compromised monitored host cannot steer the probe to an internal address. A registry entry itself can still point at an internal address: review registry changes like code.
- Credentials never go in the registry or in URLs; validation rejects user info and credential-like query parameters. Provider credentials belong in environment variables read by your providers module.
- Log lines pass through the `@shipseat/log` redaction. The package logs ids, branches, shas, run ids, owner roles and runbook paths, never request bodies or headers.

## Limits

- The workflow rules are static checks on the file text. They do not follow reusable workflows or composite actions into other files, and `pinned-actions` cannot tell whether a SHA is a real, reviewed commit.
- `no-secrets-in-run` looks for `secrets` inside `${{ }}` in `run:` values only.
- `forbid-pull-request-target-checkout` recognises the common head-checkout patterns (`ref` or `repository` containing the pull request head, `head_ref`, `workflow_run` head, `gh pr checkout`); it is a guardrail, not a proof.
