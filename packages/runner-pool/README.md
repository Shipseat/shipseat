# @shipseat/runner-pool

Decides how many CI runners should exist, and asks a compute provider to add or remove them, within hard limits.

> Status: `reference`. It creates machines only through the `compute` port, which is **experimental** (see [`docs/compatibility.md`](../../docs/compatibility.md)). Only the in-memory provider ships, so nothing here creates a real machine until you write or install a real `compute` provider as a separate package. Expect the port to change.

> Warning: do not attach self-hosted runners to a public repository. Anyone who can open a pull request can run code on those machines. Securing the runner image and its network is your job, not this package's.

## The problem

A fixed runner fleet is either idle and costly or too small and slow. Scaling it by hand drifts out of date. Unbounded autoscaling is worse: a stuck queue or a crash loop quietly turns into a large bill.

## What it does

- A pure function, `planPool(demand, state, config, now)`, turns the current demand into a list of actions: `provision(n)`, `drain(id)`, `destroy(id)`, `replace(id)`.
- `apply` runs that plan through the `compute` port. It changes nothing unless you pass `--execute`.
- Hard limits always win over demand: `minRunners`, `maxRunners`, and a per-day spend guard `maxSpendPerDay`.
- A busy runner is never destroyed. It is drained first, and destroyed only once it has no job.
- Unhealthy runners are replaced, at most `maxReplacementsPerHour` times, so a crash loop cannot burn money.
- A stop file is a kill switch: while it exists, no action is taken.
- Pool state lives in the `statusStore` port with revision checks. A second applier working from the same state is told it is stale and stops before touching a machine.

## Quick start

### Before you start

- Node 22 or newer.
- Run `npm install` once at the repository root.
- Commands are shown as `node src/cmd/<name>.mjs ...`, run from the package directory, `packages/runner-pool`.
- `shipseat run runner-pool <command> -- <args>` runs the same commands, in the folder you start it from, so relative paths mean the same as with `node`. After the root `npm install`, `npx shipseat` works anywhere inside the repository: it uses the nearest `shipseat.config.json`, which is the one at the repository root unless you add your own (see the root `README.md`).
- Add `--pretty` to the `shipseat` command for readable output: `npx shipseat --pretty run runner-pool example`. Only `shipseat` accepts it. The package commands reject it as an unknown option.
- `node install.mjs` writes `runner-pool.config.json` into the current directory, only if it is missing. Its own run of the example uses in-memory providers.
- Terms. A *runner* is one machine that runs CI jobs. *compute* is the port (a named interface from `@shipseat/hub`) that creates and destroys machines. *statusStore* is the port that keeps the pool's state document. *notifier* is the port that sends a message. A runner is *pending* when the pool created it but the CI system does not list it yet. Saved state is *stale* when another applier changed it after you read it; the write is then refused. A runner is *unhealthy* when it is registered but not usable (offline or failing its health check).

### Install and run the example

Run from the repository root, or from any folder where you want the starter config, with the path to this package: `install.mjs` writes into the current folder.

```
node packages/runner-pool/install.mjs --dry-run   # lists every change it would make
node packages/runner-pool/install.mjs             # writes a starter runner-pool.config.json if missing, runs the example
```

### Use the example files

From `packages/runner-pool`:

```
node src/cmd/check.mjs  --config examples/runner-pool.config.json
node src/cmd/plan.mjs   --config examples/runner-pool.config.json --demand-file examples/demand-busy.json
node src/cmd/apply.mjs  --config examples/runner-pool.config.json --demand-file examples/demand-busy.json --providers examples/providers.mjs
node src/cmd/apply.mjs  --config examples/runner-pool.config.json --demand-file examples/demand-busy.json --providers examples/providers.mjs --execute
node src/cmd/status.mjs --config examples/runner-pool.config.json --providers examples/providers.mjs
node src/cmd/drain.mjs  shop-runner-0-0 --config examples/runner-pool.config.json --providers examples/providers.mjs --execute
```

With the CLI, each line is `npx shipseat run runner-pool <command> -- <the same arguments>`.

The example providers keep pool state in `runner-pool-state.json` in the working directory (change it with `RUNNER_POOL_STATE`). The machines exist in memory only, so no real machine is created.

Run the `apply --execute` line twice. The second run says `nothing to change`. That is because of the scale-up cooldown (`scaleUpCooldownSeconds`, 60 seconds in the example config), not because the pool is full: the first run recorded a scale-up and the second run is inside the cooldown. The plan shows the reason `scale-up-cooldown`. Run it again after the cooldown, or delete `runner-pool-state.json`, to see a different result.

| Command | What it does |
|---|---|
| `plan` | Print the plan for the current demand. Changes nothing. |
| `apply` | Plan, then run the plan through `compute`. Dry run unless `--execute`. |
| `status` | Recorded runners, spend today, last scale times, replacements in the last hour, operations whose outcome is unconfirmed. |
| `drain <id>` | Record that a runner is draining and call the drain hook. Needs `--execute`. |
| `check` | Validate the config and its limits (and a demand file with `--demand-file`). |
| `example` | Run a scale-up, repeat, scale-down and destroy scenario with in-memory providers. |

Options: `--config <file>` (default `./runner-pool.config.json`, defaults when absent), `--demand-file <file>`, `--providers <module>`, `--execute`.

## Example

A runnable scenario with in-memory providers and a fake clock is `src/main.mjs` (`shipseat run runner-pool example`). From code:

```js
import { MemoryCompute, MemoryStatusStore } from '@shipseat/hub/memory';
import { resolveConfig, runApply, fileDemandSource } from '@shipseat/runner-pool';

const config = resolveConfig({ maxRunners: 4, jobsPerRunner: 2, maxSpendPerDay: 96 });
const { plan, result } = await runApply({
  config,
  getDemand: fileDemandSource('examples/demand-busy.json'),
  compute: new MemoryCompute(),
  statusStore: new MemoryStatusStore(),
  execute: true,
  log,                       // a @shipseat/log logger
});
```

## Writing a real demand source

Demand comes from one injected function, `getDemand()`, returning:

```js
{
  queued: 6,     // jobs waiting for a runner
  running: 2,    // jobs running now
  idle: 1,       // runners with no job
  runners: [
    { id: 'shop-runner-0-1', state: 'busy',      ageSeconds: 4000, idleSeconds: 0 },
    { id: 'shop-runner-0-2', state: 'idle',      ageSeconds: 4000, idleSeconds: 900 },
    { id: 'shop-runner-0-3', state: 'draining',  ageSeconds: 4000, idleSeconds: 30 },
    { id: 'shop-runner-0-4', state: 'unhealthy', ageSeconds: 4000, idleSeconds: 0 },
  ],
}
```

Rules for the source:

- `id` is the machine name the compute provider uses, so `destroy(id)` reaches the right machine.
- `idleSeconds` is the time since the runner last had a job, and `0` while a job runs. For a `draining` runner, `idleSeconds > 0` means it has no job and may be destroyed.
- `unhealthy` means the runner is registered but not usable (offline, failing its health check).
- Query your CI system's API in the function. Keep credentials in environment variables, never in the config or the demand data.
- A runner this pool created that the source does not list yet counts as `pending`: it is counted, never scaled down, and treated as unhealthy after `registrationTimeoutSeconds`.

Draining: the pool records the intent and calls `drainRunner(id)`. How a runner stops taking jobs (a label, a CI API call, a signal) is provider-specific, so you supply it. The default does nothing.

A providers module for `--providers` exports `createProviders({ config, log })` returning `{ compute, statusStore, notifier?, drainRunner?, getDemand? }`. See `examples/providers.mjs`.

## How the plan is decided

1. A draining runner with no job is destroyed.
2. An unhealthy runner is replaced (destroy, then provision), up to `maxReplacementsPerHour` in any rolling hour. Beyond that it is left in place and the plan says `replacement-cap`.
3. Scale up when `queued > scaleUpQueueThreshold`: add `ceil(queued / jobsPerRunner)` runners, minus idle and pending runners that will take the work, at most `maxStepUp`, and not inside `scaleUpCooldownSeconds` of the last scale-up. Below `minRunners` the pool fills up to the minimum regardless of the queue and the cooldown.
4. The result is cut to `maxRunners` (`max-runners`), then to what `maxSpendPerDay` allows (`spend-cap`).
5. Scale down only when nothing is queued and nothing was added: drain runners idle longer than `idleSeconds`, longest first, never below `minRunners`, and not inside `scaleDownCooldownSeconds` of the last scale action.

Spend guard: the pool tracks cost for the current UTC day (`costPerRunnerHour` times runner-hours). An action that adds runners is dropped when today's cost so far plus the cost of keeping the resulting fleet up until midnight UTC would exceed `maxSpendPerDay`. The first time this happens in a UTC day it is logged as a warning and sent through the `notifier` port, once per day. Shrinking and replacing are never blocked by the cap. Cost units are your own (money, credits, anything); the cap is a guard, not an invoice.

## Configuration

`runner-pool.config.json`. Unknown keys are rejected. Every value has a default.

| Setting | Default | Meaning |
|---|---|---|
| `minRunners` | `0` | Never scale down below this many active runners. Integer >= 0. |
| `maxRunners` | `5` | Never have more runners than this (all runners count, including draining ones). Integer >= 1. |
| `jobsPerRunner` | `1` | Queued jobs one new runner is expected to take. |
| `scaleUpQueueThreshold` | `0` | Scale up only when `queued` is greater than this. |
| `maxStepUp` | `2` | Most runners added by one queue-driven scale-up. |
| `idleSeconds` | `300` | A runner must be idle longer than this to be drained. |
| `scaleUpCooldownSeconds` | `60` | Minimum time between queue-driven scale-ups. |
| `scaleDownCooldownSeconds` | `300` | Minimum time between a scale action and the next drain. |
| `maxReplacementsPerHour` | `3` | Cap on replacements in any rolling hour. `0` turns replacement off. |
| `costPerRunnerHour` | `1` | Your cost unit per runner-hour. Number > 0. |
| `maxSpendPerDay` | `120` | Spend guard per UTC day, in your cost unit. Must cover `minRunners` for a full day. |
| `stateKey` | `runner-pool/state` | Key of the state document in the `statusStore`. |
| `stopFile` | `runner-pool.stop` | While this file exists no action is taken. Relative paths resolve from the working directory. |
| `labels` | `[]` | Strings passed to the provider on provision. |
| `machine` | `{ "size": "small", "image": "runner-image" }` | Opaque `size` and `image` strings passed to the provider. |
| `namePrefix` | `runner` | New machines are named `<prefix>-<n>-<i>`. Lowercase letters, digits, dashes. |
| `actionTimeoutSeconds` | `120` | Time limit for each provider call. |
| `registrationTimeoutSeconds` | `600` | How long a created runner may stay unlisted before it counts as unhealthy. |
| `notifyChannel` | `runner-pool` | Channel passed to the `notifier` for the spend-cap message. |

The example providers module also reads one environment variable:

| Variable | Default | Meaning |
|---|---|---|
| `RUNNER_POOL_STATE` | `runner-pool-state.json` | File where `examples/providers.mjs` keeps the pool state. Not a config key. |

## How it fits

Runs under `shipseat run runner-pool <command>`. It requires the `compute` (experimental), `statusStore` and `notifier` ports from `@shipseat/hub`, and logs through `@shipseat/log` (events start with `runner-pool.`). It provides no port. Operating notes: [`docs/operations.md`](docs/operations.md). What it can change and what it trusts: [`SECURITY-MODEL.md`](SECURITY-MODEL.md).

## Upgrade and uninstall

`install.mjs` writes a starter `runner-pool.config.json` in the current folder only if none exists, then runs the example (in memory). Remove that file to uninstall. Pool state lives in your `statusStore` under `stateKey`: delete that key to forget the pool. Machines are never removed by uninstalling; destroy them through your provider first (`drain` and `apply --execute` with an empty demand, or your provider's own tools). The config format is versioned with the package; unknown keys are errors, so a config from a newer version fails loudly rather than being half applied.
