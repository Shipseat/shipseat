# Shipseat

Generic building blocks for running software delivery with agents and automation: plugin contract, swappable providers, and one log format shared by everything.

Status: early (`0.x`). The core (`@shipseat/log`, `@shipseat/hub`), a runnable reference walk and ten reference packages exist. Protocol 1 is still a draft: see [known gaps](docs/known-gaps.md).

## The problem

Automation around delivery (claiming work, running checks, reviewing, merging, reporting) tends to be hard-wired to one tracker, one chat tool, one model vendor, and logs nobody can read the same way twice.

## What it gives you

- A plugin manifest (`shipseat-plugin.json`) and an org config, both versioned with a `protocol` number.
- Provider ports with in-memory implementations and conformance suites: `workTracker`, `sourceControl`, `changeReview`, `notifier`, `llm`, `statusStore` (and `compute`, experimental).
- A log contract: one JSON line per event with UTC time, level, repo, component, run id, event, message. Secrets and emails are redacted.
- A CLI: `shipseat list | doctor | run | status`.

## Quick start

Run the first two commands from the repository root. `npm install` links the workspace packages, which is why `npx shipseat` works inside `examples/reference`.

```
npm install
npm test
cd examples/reference
npx shipseat --pretty run reference walk
npx shipseat --pretty status
```

Needs Node 22 or newer. No build step. The Node code is written to run on Windows, macOS and Linux, and CI runs on all three (workflow in `.github/workflows/ci.yml`). Docker-based parts are supported on Linux x64 and experimental elsewhere.

Words used above and below:

- Plugin manifest: `shipseat-plugin.json`, the file that names a package, its commands and the ports it provides or needs.
- Protocol number: the integer `protocol` in a manifest, config or log line; it changes only on a breaking change (see [`docs/compatibility.md`](docs/compatibility.md)).
- Port: an interface for one kind of provider, such as `notifier` or `workTracker`.
- Capability: one optional thing a provider says it can do; a provider lists only what it really implements.
- Conformance suite: shared tests that a provider runs to prove it meets its port.

CLI form: `shipseat run <plugin> <command> [-- args]`. Arguments for the plugin go after `--`.

- Config: `shipseat` reads `shipseat.config.json` from the current folder, or the file given with `--config`. The repository root has one that lists every package under `packages/`, so `npx shipseat run <package> <command>` works from the root after `npm install`. From another folder, run `node <path-to-shipseat>/packages/hub/bin/shipseat.mjs --config <path-to-shipseat>/shipseat.config.json run ...`, or write your own `shipseat.config.json` there.
- Folder: the plugin runs in the folder you started `shipseat` from. Relative paths in its arguments, and the package's own config file lookup, mean the same as when you run the package with `node`.
- Environment: the plugin gets only basic system variables (`PATH`, `HOME`, temp dirs, `LANG`, `TZ`, `NODE_OPTIONS`), the `SHIPSEAT_*` run variables, and the variables it asks for. A package asks in its manifest (`"env": ["DB_SAFE_ACCESS_KILL"]`); you add names your own config chooses (tokens, engine credentials, `worker.env`) in `shipseat.config.json` under `"env": { "<plugin>": ["NAME", ...] }`. `SHIPSEAT_PASS_<NAME>=value` also arrives as `<NAME>=value`. Other variables, such as ambient cloud credentials, never reach a plugin. The plugin sees the list of allowed names in `SHIPSEAT_ENV`, so a package can refuse to run when a variable it depends on could not have reached it.

## Layout

| Path | What |
|---|---|
| [`packages/log`](packages/log) | The log contract and logger |
| [`packages/hub`](packages/hub) | Plugin contract, ports, in-memory providers, conformance, CLI |
| [`packages/db-deploy`](packages/db-deploy) | Versioned, journaled SQL deployment with a ledger in the database |
| [`packages/db-safe-access`](packages/db-safe-access) | Guarded read-only database queries and a human hand-off workflow |
| [`packages/ci-guardrails`](packages/ci-guardrails) | Rules that lint CI workflow files, and a branch watcher |
| [`packages/observability-stack`](packages/observability-stack) | Docker Compose logging stack (Loki, Grafana, oauth2-proxy) and a log shipper |
| [`packages/dev-guards`](packages/dev-guards) | Claude Code hooks that block risky git commands and pushes after repeated failures, plus shared MCP config |
| [`packages/e2e-demo`](packages/e2e-demo) | Asserted end-to-end scenes driven over HTTP, plus a feature coverage map |
| [`packages/night-train`](packages/night-train) | Bounded unattended loop: claim one item, run a worker, verify, open a change for review |
| [`packages/runner-pool`](packages/runner-pool) | Plans and applies CI runner pool size within hard count and spend limits (experimental compute port) |
| [`packages/pr-autopilot`](packages/pr-autopilot) | Bounded fix-and-review loop for a change; auto-merge is off by default |
| [`packages/review-panel`](packages/review-panel) | Several model reviewers combined by a configurable decision rule |
| [`examples/reference`](examples/reference) | End-to-end walk with in-memory providers |
| [`templates/package`](templates/package) | Template for a new package (`node scripts/new-package.mjs <name> "<description>"`) |
| [`docs/`](docs/) | Compatibility policy and design notes |

## Writing a provider

Implement a port from `@shipseat/hub` and run its conformance suite:

```js
import { defineConformance } from '@shipseat/hub/conformance';
defineConformance('notifier', () => new MyNotifier());
```

Declare only the capabilities you really implement. A capability you cannot back is left out, never faked.

## Platforms

Node code is tested in CI on Linux, macOS and Windows. Anything that needs Docker is supported on Linux x64 and `experimental` elsewhere.

## Licence

MIT. See [`LICENSE`](LICENSE).

More: [contributing](CONTRIBUTING.md) · [security](SECURITY.md) · [support](SUPPORT.md) · [code of conduct](CODE_OF_CONDUCT.md) · [compatibility policy](docs/compatibility.md) · [known gaps](docs/known-gaps.md) · [reference walk](examples/reference/README.md)
