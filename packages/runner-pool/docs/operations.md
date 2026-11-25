# Operations: runner-pool

- **Resources:** one short-lived Node process per run. A few MB of memory, no disk beyond the log file, CPU for milliseconds. Run `apply --execute` from a scheduler every minute or two; there is no daemon.
- **Cost:** the package itself is free. The cost is the machines it asks your provider to create. `costPerRunnerHour` and `maxSpendPerDay` are your own units and a guard, not an invoice: compare them with the provider's bill. A cap of `maxRunners * 24 * costPerRunnerHour` never binds; lower it to make the cap bite. `check` warns when the cap can bind before `maxRunners` does.
- **Logs:** JSON lines through `@shipseat/log`, events named `runner-pool.*`. A quiet run is about three lines (`plan`, `apply.noop`). A scaling run adds a start and ok line per action. Roughly 1 to 5 KB per run, so 1.5 to 7 MB a day at one run per minute. Retention is up to you; rotate the file in `SHIPSEAT_LOG_DIR`.
- **Backup and restore:** the only state is one JSON document in your `statusStore` under `stateKey` (recorded runners, last scale times, replacement times, spend today, operation records). Back it up with the store. If it is lost, the pool restarts from what the demand source lists, but it forgets which runners were draining, the replacement count and today's spend, so run `status` and check the provider before the next `apply --execute`.
- **Failure modes:**
  - Provider outage or error: the failed step is recorded as `failed` and is not counted as a runner; the next run plans again. Repeated failures are bounded by the cooldown and `maxStepUp`.
  - Timeout (`actionTimeoutSeconds`): the outcome is unknown. The operation is recorded as `unknown`, the runner is not counted, and `status` lists it as unconfirmed. Look for a machine with that name at the provider and remove it by hand if it exists.
  - A crash in the middle of an apply leaves operations as `pending`. Same handling as `unknown`.
  - Two appliers at once: the second stops with `runner-pool.apply.stale` before it creates anything. If the state moves while a step is running, that step's machine may be unrecorded; the log line says so and names the step.
  - State store outage: `apply` fails before any action. Nothing is changed.
  - Demand source returns bad data: the run fails and names the field. Nothing is changed.
  - Spend cap reached: growth is dropped, one warning and one notification per UTC day. Raise the cap or wait for the next day.
  - Crash loop: replacements stop at `maxReplacementsPerHour` and the plan says `replacement-cap`. An unhealthy runner left in place counts toward `minRunners`, so the minimum does not hide the loop by adding more machines. Fix the image, then wait for the hour to pass (the replacement cap does not create the stop file).
  - Kill switch: create the file named by `stopFile`. Every `apply` and `drain` logs `runner-pool.stopped` and does nothing. Delete the file to resume.
- **Platforms:** Node code only, tested on Linux, macOS and Windows. No Docker. The real provider you plug in has its own platform notes.
- **Scheduling:** two overlapping runs are safe (the loser stops as stale), but schedule runs a minute or more apart to keep logs readable.
- **Experimental port:** `compute` may change without a major version. Pin the version of this package and of `@shipseat/hub` together.
