# Operations: observability-stack

## Flow

```mermaid
flowchart LR
  F[*.jsonl log files] --> S[ship: validate, batch, offsets]
  S -->|POST /loki/api/v1/push| L[(Loki)]
  L --> G[Grafana]
  G --> P[oauth2-proxy :4180]
  P --> B[Browser, Google sign-in]
```

Loki and Grafana are on an internal Docker network. The proxy is the only published service. Loki is additionally bound to `127.0.0.1` for the shipper (`ports.loki`).

## Resources and sizing

Rough starting points on a single host; measure before relying on them.

| Use | Volume | Host | Notes |
|---|---|---|---|
| Small | up to about 1 GB of logs per day, a handful of viewers | 2 vCPU, 4 GB RAM, 20 GB disk | Loki, Grafana and the proxy idle at a few hundred MB combined |
| Medium | up to about 10 GB per day, tens of viewers | 4 vCPU, 8 to 16 GB RAM, disk = daily volume x retention x 0.3 (compressed) | Raise `batchSize`; watch Loki memory during dashboard queries over long ranges |

Beyond medium, a single filesystem-backed Loki is the wrong tool: move to object storage and a scaled Loki deployment (outside this package).

The shipper is a Node process: tens of MB of memory, one core at most while catching up.

## Cost

No paid service is required. Cost is the host and its disk. Google sign-in is free for an OAuth client.

## Logs

- The package logs through `@shipseat/log`. With `SHIPSEAT_LOG_DIR` set, entries go to `observability-stack.jsonl` there, so the stack can ship and show its own logs.
- Container logs: `docker compose -f <outDir>/docker-compose.yml logs`.
- Dropped lines are logged as `ship.dropped` with a count, never with content.

## Retention and backup

- Retention is `retentionDays` (default 30), enforced by the Loki compactor; samples older than the retention are rejected on push.
- State lives in two named volumes: `shipseat-observability_loki-data` (the logs) and `shipseat-observability_grafana-data` (users, preferences). The dashboard itself is provisioned from files and needs no backup.
- Backup: stop the stack (`down`) for a consistent copy, then archive the volumes, for example
  `docker run --rm -v shipseat-observability_loki-data:/data -v "$PWD":/backup alpine tar czf /backup/loki-data.tgz -C /data .`
  Restore by creating the volume and extracting the archive into it before `up`.
- The source of truth for the logs is still the `*.jsonl` files. If Loki is lost, remove the state file and run `ship` to load everything that is still on disk.
- Also keep: `observability.config.json` (and `.env` in your password manager, not in git).

## Failure modes

| Situation | What happens | Recovery |
|---|---|---|
| Loki down or slow | Pushes retry with backoff; offsets do not move; `ship --once` exits non-zero naming the file | Fix Loki and rerun; nothing is lost or duplicated |
| Loki rejects a batch (4xx, for example too old) | That file stops at the last good offset and is reported each pass | Fix the cause (retention, bad data) or move the offending file away |
| Log file rotated or truncated | Offset resets and the new content ships from the start | None |
| State file corrupt | `ship` refuses and names the file | Delete it to re-ship everything (Loki ignores nothing, so duplicates are possible in that case) |
| Missing OAuth variables | `up` refuses, names the variables | Fill `.env` |
| Docker missing | `up` / `down` refuse with a message | Install Docker with the compose plugin |
| Google outage | Nobody can sign in; logs keep being stored | Wait; the shipper does not depend on Google |

Re-running a stack command is safe: `init` keeps existing files, `render` rewrites only changed files, `up` is idempotent in Docker Compose, and `ship` resumes from its offsets.

## What the Google gateway does and does not protect

Does:
- Requires a Google sign-in and only lets in emails on `allowedEmails` (matched case-insensitively).
- Keeps Grafana and Loki off the public network: only the proxy port is published, and Grafana trusts the identity header only from inside the internal network. Grafana has no login form and no anonymous access; signed-in users get the Viewer role.

Does not:
- Provide TLS. Put the proxy behind a TLS terminator and set `publicUrl` to the `https` address, otherwise cookies and logs travel in clear text.
- Rotate secrets, revoke sessions on demand, or log who viewed what beyond Grafana's own logs.
- Protect the Loki push endpoint on `127.0.0.1:3100`: anyone on the host can write logs. Loki itself has no authentication here.
- Replace network policy, firewalling or host hardening.
- Make the example production-ready. It is an example gateway; TLS, secret rotation and network policy are the operator's job.
- Hide data that the logs contain. The log contract already redacts secrets and emails; the dashboard shows what was logged.

## Platforms

Node code (`init`, `render`, `ship`, `smoke`, tests): Linux, macOS and Windows. Docker stack: Linux x64 supported; macOS ARM and Windows `experimental` (images are multi-arch but the healthchecks and volume paths are not verified there). The healthchecks use `wget` inside the pinned images; verify them when you change image versions.
