# @shipseat/e2e-demo

Asserted end-to-end scenes, one rerunnable command to run them, and a coverage map that lists the features no scene covers.

> Status: `reference`. See `shipseat-plugin.json` for the role and the platforms it is tested on.

## The problem

"Does the whole thing work?" is usually answered by a person clicking through the product before a merge. That is slow, it is not repeatable, and nobody can say afterwards what was actually checked. Scenes that assert, a map of what they cover, and a single command turn the question into a check anyone can run.

## What it does

- Runs **scenes**: JSON files with ordered steps. Each step performs an action against the target and asserts on the result.
- A scene with no assertion is rejected. A scene that only "looks around" proves nothing.
- Runs scenes in order or in parallel, with per-step and per-scene timeouts, optional retries (a scene that passes only after a retry is reported as `flaky`), `--bail`, and `cleanup` steps that run even after a failure.
- Writes a JSON result file and logs a one-line summary. Exit code is non-zero when any scene failed.
- Keeps a **coverage map**: `coverage.json` declares features, scenes list the feature ids they cover, and `coverage` reports the features with no scene and the scenes that name a feature that does not exist.
- Never touches a host you did not list. See [`SECURITY-MODEL.md`](SECURITY-MODEL.md).

There is no browser in this package. A scene drives the target through a **driver**. One driver ships, `http` (built on `fetch`). A browser driver is a separate package someone can write against the interface below.

## Quick start

### Before you start

- Node 22 or newer.
- Run `npm install` once at the repository root.
- Commands are shown as `node src/bin/<name>.mjs ...`. The path is relative to the package directory, `packages/e2e-demo`. The commands read `e2e-demo.config.json` from the current directory unless you pass `--config`.
- `shipseat run e2e-demo <command> -- <args>` runs the same commands, in the folder you start it from, so relative paths mean the same as with `node`. After the root `npm install`, `npx shipseat` works anywhere inside the repository: it uses the nearest `shipseat.config.json`, which is the one at the repository root unless you add your own (see the root `README.md`).
- Add `--pretty` to the `shipseat` command for readable output: `npx shipseat --pretty run e2e-demo example`. Only `shipseat` accepts it. The package commands reject it as an unknown option.
- `node install.mjs` writes its files into the current directory (see "Upgrade and uninstall"). Its own run of the example uses a temporary directory.
- Port: a TCP port a server listens on. The shop example listens on port 3000 unless `PORT` is set.

### Install and run the example

Run from the repository root, or from any folder where you want the starter config, with the path to this package: `install.mjs` writes into the current folder.

```
node packages/e2e-demo/install.mjs --dry-run   # lists every change it would make
node packages/e2e-demo/install.mjs             # writes the starter files into the current directory, runs the example
```

### Step by step

From `packages/e2e-demo`, with a project directory of your own:

```
node src/bin/init.mjs --dir <project-dir>                          # config, one sample scene, coverage.json (existing files are kept)
node src/bin/validate.mjs --config <project-dir>/e2e-demo.config.json   # check scenes and feature ids, runs nothing
node src/bin/run.mjs --config <project-dir>/e2e-demo.config.json         # run the scenes
node src/bin/coverage.mjs --config <project-dir>/e2e-demo.config.json   # which features have no scene
```

The starter config sets `tokenEnv` to `SHOP_TOKEN`. The environment variable named by `tokenEnv` must be set before `run`, or every scene fails at setup and names the variable. The starter targets `http://127.0.0.1:3000`, so start a server there first (the shop example below is one).

Through the CLI: `npx shipseat run e2e-demo run -- --config <project-dir>/e2e-demo.config.json --tag smoke`.

## Example

`examples/shop/` has a tiny `node:http` shop (products are public, orders need a bearer token), five scenes and a coverage map with one feature (`products.detail`) deliberately left uncovered so the report has something to show.

Run everything in one process from `packages/e2e-demo` (starts the shop on a random local port, runs the scenes, prints coverage, stops the shop):

```
node src/main.mjs
```

Or run the pieces yourself, in two terminals, both from `packages/e2e-demo`:

```
SHOP_TOKEN=<any-value> node examples/shop/server.mjs
SHOP_TOKEN=<same-value> node src/bin/run.mjs --config examples/shop/e2e-demo.config.json
```

(On Windows PowerShell set the variable first: `$env:SHOP_TOKEN = '<value>'`.) The shop listens on port 3000 unless `PORT` is set; keep `baseUrl` in the config in step.

Coverage numbers differ between the two sets of files. The starter `coverage.json` that `init` writes lists 3 features and its one sample scene covers 1. The shop example's `coverage.json` lists 6 features and its scenes cover 5.

### A scene

```json
{
  "id": "create-order",
  "title": "An order can be created, read back, and is removed afterwards",
  "covers": ["orders.create", "orders.read"],
  "tags": ["orders"],
  "steps": [
    {
      "id": "create",
      "action": { "name": "request", "args": { "method": "POST", "path": "/orders", "body": { "items": [{ "productId": "p-100", "quantity": 2 }], "note": "run-{{runId}}" } } },
      "expect": [
        { "path": "status", "op": "equals", "value": 201 },
        { "path": "body.status", "op": "equals", "value": "new" }
      ],
      "save": { "orderId": "body.id" }
    },
    {
      "id": "read-back",
      "action": { "name": "request", "args": { "method": "GET", "path": "/orders/{{orderId}}" } },
      "expect": [{ "path": "body.id", "op": "equals", "value": "{{orderId}}" }]
    }
  ],
  "cleanup": [
    { "id": "delete-order", "action": { "name": "request", "args": { "method": "DELETE", "path": "/orders/{{orderId}}" } }, "expect": [{ "path": "status", "op": "equals", "value": 204 }] }
  ]
}
```

Scene fields: `id`, `title`, `covers[]`, `tags[]`, `timeoutMs` (whole scene), `retries`, `module` (see below), `steps[]`, `cleanup[]`. Step fields: `id`, `action { name, args }`, `expect[]`, `save { name: path }`, `timeoutMs`. Unknown fields are rejected.

The `http` driver's only action is `request`. Its `args` are `method`, `path`, `query`, `headers`, `body`, `auth` and `redirect`. `redirect` is an `args` field, not a step field: `"redirect": "manual"` returns a 3xx response as it is, so a step can assert on it. Without it, redirects to the same host are followed (at most 5).

- **Paths** address the result: `status`, `body.items[0].id`, `headers.content-type` (header names are lower case). A path that is not in the result fails every op except `exists`, including `notEquals`, so a typo in a path cannot pass silently.
- **Ops**: `equals`, `notEquals` (deep comparison), `contains` (substring of a string, or element of an array), `matches` (regular expression), `exists` (value `true` or `false`, default `true`), `lt`, `gt` (numbers), `oneOf` (list).
- **Saved values**: `save` stores a value from the result; later steps use it as `{{name}}`. A string that is only one reference keeps the value's type (a number stays a number). `{{runId}}` is built in: one value per run, handy for unique test data. A reference nothing saved fails the step and names it.
- **Custom steps**: `"module": "steps.mjs"` (a path inside the scenes directory) loads a module that exports `actions = { name(args, ctx) { return result; } }`. A step whose action name is in the module runs there instead of in the driver. Use it for a one-off that does not fit the driver.

### Writing a driver

A driver is an object:

```js
{
  name: 'my-driver',
  setup(ctx) {},            // optional, once per scene attempt
  async call(step, ctx) {}, // required: run step.action ({ name, args }), return a result object
  teardown(ctx) {},         // optional, always runs after the scene, even after a failure
}
```

- `ctx` is fresh for every scene attempt: `{ runId, config, vars, secrets, signal }`. Keep per-scene state (a browser page, a cookie jar) on it, never in module variables, so parallel scenes cannot see each other.
- The result is whatever your driver returns; scenes address it with paths. For consistency return `{ status, headers, body }` or, for a browser, something like `{ url, title, text }`.
- `call` must stop when `ctx.signal` aborts (a step or scene timeout). A driver that ignores the signal still gets a timeout failure, but leaks the work.
- Push every secret value your driver holds onto `ctx.secrets`. Failure output and result files have those values replaced with `[redacted]`.
- Use it from code: `import { loadConfig, runSuite } from '@shipseat/e2e-demo'`, then `runSuite(loadConfig(file), { log, driver: myDriver })`. `log` is a `@shipseat/log` logger. Without `driver`, the `http` driver is used.

### Keeping scenes independent and rerunnable

- Create your own test data in the scene and give it a unique name with `{{runId}}`. Never depend on rows another scene or an earlier run left behind.
- Put the undo in `cleanup`. Cleanup steps always run, after a failure and after a timeout. A cleanup step that needs a value no earlier step saved is skipped (nothing was created), and a cleanup step that fails fails the scene, so leftovers are never silent.
- A second run of the whole suite must pass for the same reason the first did. If it does not, the scenes share state.
- Scenes may run in any order and in parallel. Keep each one self-contained.

### Never point scenes at production

Scenes create, change and delete data and they hit endpoints in a tight loop. The package will not help you do that to a live system: the base URL host must be in `allowedHosts` and every request and redirect is checked against it. Put only test environments in the list. Use a dedicated test account and token (`tokenEnv` names the environment variable that holds it), and a target that can be reset.

### Scenes versus unit tests

Unit tests check one function or module in isolation, with the world faked. They are fast and say where a bug is. Scenes check that the deployed pieces work together: routing, auth, validation, persistence, the contract the API presents. They are slower and say that something is wrong, less precisely where. This tool is the second kind: it does not replace unit tests and it is not a load test.

## Configuration

`e2e-demo.config.json` (path set with `--config`). Relative paths are resolved against the config file's directory. Unknown keys are rejected.

| Setting | Default | Meaning |
|---|---|---|
| `driver` | `http` | Driver name. Only `http` ships. |
| `baseUrl` | `http://127.0.0.1:3000` | Where `request` paths are resolved. Its host must be in `allowedHosts`. |
| `allowedHosts` | `["127.0.0.1", "localhost"]` | Hosts (or `host:port`) the driver may contact. Anything else is refused. |
| `tokenEnv` | `null` | NAME of the environment variable holding the bearer token. Never the token. |
| `scenesDir` | `scenes` | Directory with `*.scene.json` files (run in file-name order). |
| `coverageFile` | `coverage.json` | The declared feature map. |
| `resultsFile` | `e2e-results.json` | Where the JSON result of `run` is written (overwritten each run). |
| `timeoutMs` | `10000` | Default limit for one step. A step's own `timeoutMs` overrides it. |
| `retries` | `0` | Extra attempts for a failing scene (0 to 10). A scene's own `retries` overrides it. |
| `parallel` | `1` | Scenes run at once (1 to 32). `--parallel n` overrides it. Results keep scene order. |
| `failOnFlaky` | `false` | When `true`, a scene that passes only after a retry fails the run. |
| `minCoveragePercent` | `0` | `coverage` exits 1 below this percentage. 0 turns the check off. |

### Commands

| Command | Flags | What |
|---|---|---|
| `init` | `--dir`, `--dry-run` | Write config, sample scene, `coverage.json`. Existing files are left alone and reported. |
| `list` | `--config` | Scene ids, titles, tags, covered features. |
| `validate` | `--config` | Check every scene file and every feature id. Runs nothing. |
| `run` | `--config`, `--tag t` (repeatable), `--scene id` (repeatable), `--bail`, `--parallel n` | Run scenes. Exit 1 if any failed (or flaky with `failOnFlaky`). |
| `coverage` | `--config` | Covered and uncovered features by area. Exit 1 under `minCoveragePercent` or when a scene names an unknown feature. |

`coverage.json`:

```json
{ "features": [{ "id": "orders.create", "title": "Create an order", "area": "orders" }] }
```

### Reading a failure

```
step create: status equals 201, actual 500
```

The log line carries `sceneId`; the result file has, for every step, the failed `path`, `op`, `expected` and `actual`. Values that look like secrets (keys named password, token and so on, bearer tokens, the token from `tokenEnv`, cookies) are replaced with `[redacted]`.

## How it fits

Runs under `shipseat run e2e-demo <command>`. It needs no ports and provides none. Logs follow the Shipseat log contract; set `SHIPSEAT_LOG_DIR` to also write `e2e-demo.jsonl`. Wire `run` into a pre-merge check and `coverage` into a scheduled one.

## Upgrade and uninstall

`install.mjs` and `init` create `e2e-demo.config.json`, `scenes/list-products.scene.json` and `coverage.json` in the current directory, and nothing else; delete them to uninstall. Running `run` also writes the results file (default `e2e-results.json`). Upgrades never rewrite your files; new settings arrive with defaults.

## More

- [`docs/operations.md`](docs/operations.md)
