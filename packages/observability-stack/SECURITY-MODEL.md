# Security model: observability-stack

## What it automates

- Writes files into `outDir` (compose, Loki and Grafana config, dashboard, allow-list) and, for `init`, two files next to the config. It never overwrites `observability.config.json` or `.env.example`, and rewrites generated files only when their content changes.
- Runs `docker compose` with a fixed argument array via `child_process.spawn` (`shell: false`). Nothing from the config or the logs is placed on a command line except the compose file path and the `.env` path.
- Reads `*.jsonl` files from `logDir` and sends their valid lines to `lokiUrl`. Writes only its state file (and a temp folder during `smoke`, removed afterwards).

## Secrets

- Only environment variables: `OAUTH2_PROXY_CLIENT_ID`, `OAUTH2_PROXY_CLIENT_SECRET`, `OAUTH2_PROXY_COOKIE_SECRET`.
- `.env.example` has names and `<placeholder>` values. No command writes a real secret anywhere.
- The generated compose file holds only `${NAME:-}` references.
- Refusals name variables, never values. A `<placeholder>` counts as missing.
- The shipper redacts nothing itself: lines are produced by `@shipseat/log`, which redacts secrets and emails before they reach the file. Lines that fail the contract are dropped and never logged.

## Trust boundaries

| Boundary | Control |
|---|---|
| Browser to Grafana | `oauth2-proxy` with Google and an email allow-list; Grafana login form and anonymous access off; Viewer role only |
| Grafana, Loki to the network | Internal Docker network; only the proxy port is published |
| Host to Loki push endpoint | Bound to `127.0.0.1`; no authentication. Anyone with local access can push or read logs |
| Log files to Loki | Contract validation; low-cardinality labels only; no content from a rejected line is logged |

## Known limits (operator's job)

- No TLS: terminate it in front of the proxy and use an `https` `publicUrl`.
- No secret rotation, no session revocation, no audit trail beyond Grafana's logs.
- Single-node filesystem storage; no replication.
- Image versions are pinned but not scanned; update the pins on a schedule.
- The allow-list is a convenience gate, not authorization: every allowed person sees all logs.
