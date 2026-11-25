# Security model: runner-pool

What this package can change, and what it trusts.

## What it writes

| Action | When | Where |
|---|---|---|
| Create a machine | `apply --execute`, when the plan says provision or replace | Your `compute` provider |
| Destroy a machine | `apply --execute`, only for a draining runner with no job, or an unhealthy runner being replaced | Your `compute` provider |
| Call the drain hook | `apply --execute` (scale-down) or `drain <id> --execute` | Your `drainRunner(id)` function |
| Write the pool state document | When an apply claims work, after each step, and once per UTC day for the spend notice | Your `statusStore`, key `stateKey` |
| Send one message | The first time the spend cap drops an action in a UTC day | Your `notifier`, channel `notifyChannel` |
| Write one config file | `install.mjs`, only if missing | Current directory |

`plan`, `status`, `check`, and `apply` or `drain` without `--execute` change nothing and send nothing.

## What it runs

No shell, no spawned programs. One option loads code: `--providers <module>` imports a JavaScript module you name and runs it in the same process. Only point it at code you control. Nothing is loaded from the config, the demand file or the state document: those are parsed as data.

## What it trusts and does not

- The config, the demand file and the state document are untrusted data. They are validated and rejected with a message naming the file and field. Unknown config keys are errors.
- Your providers (`compute`, `statusStore`, `notifier`, `getDemand`, `drainRunner`) are trusted. `getDemand` output is validated before use.
- Runner ids from the demand source are passed to `compute.destroy`. They are limited to letters, digits and `. _ : @ -`, 1 to 64 characters.
- The pool can only create or destroy machines through the `compute` port, never more than `maxRunners`, never past `maxSpendPerDay` growth, and never a runner that the demand reports as busy.
- Credentials never go in the config or the logs. Provider credentials belong in environment variables read by your providers module. Log lines pass through the `@shipseat/log` redaction.

## Limits

- This package does not secure the runner image or its network. Hardening, patching, egress rules and secrets on the machines are the operator's job.
- Do not use self-hosted runners on public repositories. A pull request from a stranger runs code on your machines, with whatever network and credentials they have.
- The spend guard works from your own cost units and the runner counts it knows. It is a guard, not an invoice, and it cannot see machines created outside this pool.
- A provider call that times out has an unknown outcome. Such machines are listed by `status` as unconfirmed; check the provider.
- The stop file is a local file check. In a fleet of appliers on several hosts, create it where each of them can see it, or stop the schedule.
- The `compute` port is experimental and may change.
