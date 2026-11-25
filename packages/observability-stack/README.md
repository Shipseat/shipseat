# @shipseat/observability-stack

A ready log-viewing stack for the Shipseat log contract: a config file, a `.env`, and two commands after a one-time Google setup. Loki stores the logs, Grafana shows them, `oauth2-proxy` signs people in with Google against an email allow-list, and a small Node shipper moves your `*.jsonl` log files into Loki.

> Status: `reference`. Platforms: Linux x64 is supported. macOS ARM and Windows are **experimental** for the Docker stack (`up`, `down`); `init`, `render`, `ship`, `smoke` are plain Node and are tested on all three.

## Prerequisites

- Docker with Compose v2 (for `up` and `down`; the rest is plain Node).
- Node 22 or newer.
- A Google OAuth client. One-time setup in the Google Cloud console:
  1. Configure the OAuth consent screen.
  2. Create an OAuth client of type "Web application".
  3. Add the redirect URI `<publicUrl>/oauth2/callback`. Google requires HTTPS for redirect URIs that are not `localhost`.
  4. Copy the client id and client secret; they go into `.env` (see Quick start).

## The problem

Without a screen, JSON log files are just files. Teams want a live dashboard of "what ran, what failed, when" without learning four tools first.

## What it does

- `init` writes `observability.config.json` (documented defaults) and `.env.example` (variable names with `<placeholder>` values, never real secrets).
- `render` generates, byte for byte the same every time: `docker-compose.yml`, `loki-config.yml`, `allowed-emails.txt`, Grafana provisioning, and `dashboards/shipseat-logs.json`.
- `up` / `down` run `render`, then `docker compose up -d --wait` / `down`. `--dry-run` prints the exact argument list and does nothing.
- `ship` tails `*.jsonl` files, drops lines that break the log contract, and pushes the rest to Loki. The offset moves only after Loki accepted a batch, so a failed push loses nothing. Delivery is at-least-once: a crash between a successful push and the offset write can send that batch again.
- `smoke` pushes a marker line through the shipper and queries it back from Loki.

```
 *.jsonl files        shipper (ship)         Docker, internal network
 (Shipseat log   -->  validate, batch   -->  Loki  <--  Grafana  <--  oauth2-proxy  <--  browser
  contract)           offsets in a          :3100       :3000         :4180 (published)   Google sign-in
                      state file            (also on 127.0.0.1)       allow-list of emails
```

Only the proxy port is published to the network. Loki is also published on `127.0.0.1` only, so the shipper on the same host can reach it; set `ports.loki` to `null` to publish nothing else and ship from a container or another route.

## Quick start

Run from the repository root, in the folder where the config and `.env` should live (both are written in the current folder). `init` (one of the CLI commands below) only writes the config and `.env.example`; `install.mjs` checks Node and Docker first, then does the same as `init`. `--dry-run` lists what it would write.

```
node packages/observability-stack/install.mjs --dry-run     # lists what it would write
node packages/observability-stack/install.mjs               # writes the config and .env.example
```

Then:

1. Edit `observability.config.json`: set `allowedEmails` to the people who may sign in, and `publicUrl` to the address users will open.
2. Create a Google OAuth client (type "Web application") whose redirect URI is `<publicUrl>/oauth2/callback`.
3. Copy `.env.example` to `.env`, fill in the three variables, never commit `.env`:
   - `OAUTH2_PROXY_CLIENT_ID` and `OAUTH2_PROXY_CLIENT_SECRET`: from the Google client.
   - `OAUTH2_PROXY_COOKIE_SECRET`: a random value that oauth2-proxy accepts at 16, 24 or 32 bytes. This prints a suitable one:
     `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`
     It prints 32 characters, which oauth2-proxy accepts as a 32-byte secret (this length rule is from the oauth2-proxy documentation; this package does not check it).
4. Run the commands (from the folder holding the config):

```
npx shipseat run observability-stack render
npx shipseat run observability-stack up
npx shipseat run observability-stack ship
npx shipseat run observability-stack smoke
```

These use the `shipseat` CLI (see the root `README.md`; it needs `npm install` at the repository root, and arguments for the plugin go after `--`). Or directly: `node packages/observability-stack/src/cli.mjs <command> [--config path] [--dry-run] [--once] [--timeout seconds]`.

## Example

A runnable example with no Docker and no accounts (a fake Loki on a local port, a made-up shop writing logs):

```
node packages/observability-stack/examples/demo.mjs
```

It renders the stack into a temp folder and ships the shop's log twice. The log line `demo.result` shows the first pass shipped 4 lines and the second shipped 0.

## Configuration

`observability.config.json`. Relative paths resolve against the config file's folder.

| Setting | Default | Meaning |
|---|---|---|
| `outDir` | `observability` | Where `render` writes the generated files |
| `images.loki` | `grafana/loki:3.2.1` | Loki image. Must be pinned: a version tag or a digest, never `latest` |
| `images.grafana` | `grafana/grafana:11.3.0` | Grafana image, pinned |
| `images.oauth2Proxy` | `quay.io/oauth2-proxy/oauth2-proxy:v7.7.1` | Proxy image, pinned |
| `ports.proxy` | `4180` | The one published port (sign-in gateway) |
| `ports.loki` | `3100` | Loki on `127.0.0.1` only, for the shipper. `null` = do not publish |
| `publicUrl` | `http://localhost:4180` | Address users open; sets the OAuth callback and the secure-cookie flag (`https` = secure) |
| `allowedEmails` | `["admin@example.com"]` | Required, non-empty, each a valid email. Replace the placeholder |
| `retentionDays` | `30` | Loki retention (1-3650); older samples are also rejected on push |
| `logDir` | `logs` | Folder with the `*.jsonl` files to ship |
| `lokiUrl` | `http://127.0.0.1:3100` | Where the shipper pushes and `smoke` queries |
| `batchSize` | `500` | Lines per push (1-10000) |
| `pollSeconds` | `5` | Poll interval of `ship` without `--once` |
| `stateFile` | `observability/ship-state.json` | Byte offsets per file |

Secrets are environment variables only (listed in `.env.example`): `OAUTH2_PROXY_CLIENT_ID`, `OAUTH2_PROXY_CLIENT_SECRET`, `OAUTH2_PROXY_COOKIE_SECRET`. `up` refuses to start when one is missing or still a `<placeholder>`, and names the variable, never the value.

## The dashboard

`dashboards/shipseat-logs.json` queries Loki with the contract fields (parsed with `| json`): events by level over time, failures (`*.fail`) in the last 24h, last event per repo/component, and runs by run id. Variables: `repo`, `component`, `level`. `repo`, `component` and `level` are Loki labels (low cardinality); `runId` and `event` stay inside the line.

## How the shipper behaves

- Keeps a byte offset (and a fingerprint of the file start) per file in the state file; the offset moves only after Loki accepted the batch.
- A file that shrinks or is replaced is read again from the start.
- A last line without a newline waits until its newline arrives.
- 429, 5xx and network errors are retried with exponential backoff; other 4xx stop that file (the batch stays unshipped and is reported by name).
- Dropped (invalid) lines are counted and logged without their content.

## How it fits

Uses only `@shipseat/log` (the contract and `validateLine`). Produces and consumes no provider ports. Its own log lines follow the same contract, so the stack can show its own activity.

## Upgrade and uninstall

- Upgrade: change the pinned tags in the config, run `render` (only changed files are rewritten), then `up`.
- Uninstall: `down`, then `docker volume rm shipseat-observability_loki-data shipseat-observability_grafana-data` if you also want the data gone, and delete `outDir`, the state file, `observability.config.json`, `.env.example` and your `.env`.

## More

- [`docs/operations.md`](docs/operations.md)
- [`SECURITY-MODEL.md`](SECURITY-MODEL.md)
