# Shipseat

Generic building blocks for running software delivery with agents and automation: plugin contract, swappable providers, and one log format shared by everything.

Status: early. The core (`@shipseat/log`, `@shipseat/hub`) and a runnable reference walk exist. Other packages are added one at a time.

## The problem

Automation around delivery (claiming work, running checks, reviewing, merging, reporting) tends to be hard-wired to one tracker, one chat tool, one model vendor, and logs nobody can read the same way twice.

## What it gives you

- A plugin manifest (`shipseat-plugin.json`) and an org config, both versioned with a `protocol` number.
- Provider ports with in-memory implementations and conformance suites: `workTracker`, `sourceControl`, `changeReview`, `notifier`, `llm`, `statusStore` (and `compute`, experimental).
- A log contract: one JSON line per event with UTC time, level, repo, component, run id, event, message. Secrets and emails are redacted.
- A CLI: `shipseat list | doctor | run | status`.

## Quick start

```
npm install
npm test
cd examples/reference
npx shipseat --pretty run reference walk
npx shipseat --pretty status
```

Needs Node 22 or newer. No build step. Runs on Windows, macOS and Linux.

## Layout

| Path | What |
|---|---|
| `packages/log` | The log contract and logger |
| `packages/hub` | Plugin contract, ports, in-memory providers, conformance, CLI |
| `examples/reference` | End-to-end walk with in-memory providers |
| `templates/package` | Template for a new package (`node scripts/new-package.mjs <name> "<description>"`) |
| `docs/` | Compatibility policy and design notes |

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

MIT. See `LICENSE`, `CONTRIBUTING.md`.
