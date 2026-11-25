# Operations: e2e-demo

- **Resources:** one Node process. Idle: nothing runs, it is a command, not a service. Under load: memory is a few tens of MB plus the response bodies held for the current steps; CPU is negligible next to the target it calls. `parallel` sets how many scenes (and so how many open requests) run at once; the default is 1. The bundled example starts a local server on a random port for the length of one run.
- **Cost:** no paid API calls. The cost is the load placed on the target: roughly one request per step per attempt. A suite of 50 scenes with 5 steps each is about 250 requests, plus retries. Monthly cost is the compute that runs it (a CI minute or two per run).
- **Logs:** one JSON line per scene plus a summary, a few dozen lines per run for a normal suite. Retention: whatever you set for `SHIPSEAT_LOG_DIR` (`e2e-demo.jsonl`, append-only); rotate it with your usual log tooling. Events: `e2e-demo.run.*`, `e2e-demo.scene.pass|fail|flaky|invalid`, `e2e-demo.coverage.*`, `e2e-demo.init.*`. Failure messages are redacted before they are logged and before the result file is written.
- **Backup and restore:** the package keeps no state of its own. Back up what you wrote (scenes, `coverage.json`, config) in version control. `e2e-results.json` is a per-run output and is overwritten; archive it from CI if you want history.
- **Failure modes:**
  - Target down or refusing connections: every scene fails with `GET <url> failed: <code>` naming the URL; the run still finishes and exits 1.
  - Target slow: a step fails with `timed out after N ms`; the scene's cleanup still runs, but cleanup against a target that is still hanging can itself fail, and then the scene reports the cleanup failure too.
  - Token variable missing: every scene fails at setup naming the variable, and nothing is sent.
  - Scene file broken: `run` and `validate` stop before anything is sent and name the file and problem.
  - Process killed mid-run (CI cancel): cleanup steps do not run, so test data may be left behind. Give test data a recognisable name (`{{runId}}`) so a periodic sweep can remove it, and run against a resettable environment.
  - A scene fails only sometimes: use `retries` to surface it as `flaky` rather than hiding it, and `failOnFlaky` to make it fail once you want it fixed.
- **Platforms:** plain Node 22 or newer code, tested on Linux, macOS and Windows. No Docker, no shell, no native dependencies.
