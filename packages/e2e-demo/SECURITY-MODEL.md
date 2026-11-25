# Security model: e2e-demo

This package sends requests that create, change and delete data on a target system, and it can load code from the scenes directory. This is what it will and will not do.

## What it can do

- Send HTTP requests to the hosts you list, with a bearer token and cookies.
- Write a results file and, with `init`, the starter files. It writes nothing else.
- Import a scene's optional `module` (`.mjs`) from the scenes directory and call its exported actions. That is arbitrary code: treat the scenes directory like source code, review it like source code, and never run scenes from an untrusted source.

It does not start a shell, does not spawn programs, and does not read files outside the config, scenes, coverage and results paths.

## Guards

| Risk | Guard |
|---|---|
| A scene hits production by accident | `allowedHosts` is required to contain the `baseUrl` host (config is rejected otherwise). The http driver checks the host of every request, before sending, against the list. A scene that names another host in `path` (`https://other.example/x` or `//other.example/x`) fails without a request being made. The default list is local addresses only. |
| A redirect leads somewhere else | Redirects are followed by hand. A redirect to a different host (or port) than the request that produced it is refused, even when that host is also allowed. Use `"redirect": "manual"` in the request step's `args` to assert on a 3xx without following it. At most 5 redirects are followed. |
| Token leaks to another origin | The bearer token is sent only to the `baseUrl` origin. Cookies are kept per host. |
| Token or cookie in output | The token is read from the environment variable named by `tokenEnv`; the config holds the name, never the value, and a value that does not look like a variable name is rejected. The token, every cookie value, keys such as `password` or `authorization`, bearer and JWT patterns and email addresses are replaced with `[redacted]` in failure messages, logs and the result file. |
| Scene path escape | `module` must be a relative `.mjs` path with no `..` and no absolute part, inside the scenes directory. |
| A scene that proves nothing | Validation rejects a scene with no assertion, an unknown op, an unknown field, or a duplicate id. |
| Hung target | Per-step and per-scene timeouts abort the request. |

## What it does not protect against

- A scene that is itself harmful against an allowed host (for example `DELETE /everything` on a shared test system). Keep allowed hosts to environments you can reset, and use a test account whose token can do only what the scenes need.
- Secrets that the target echoes in a form the redaction does not recognise (a custom token format in a field with an ordinary name). The token you configure and all cookies are always scrubbed; other values rely on key names and common patterns.
- A malicious `module`. See above.

## Handling the token

Store it in your CI secret store or a user environment variable, create it for the test account only, and rotate it if it appears in any output. Do not put it in `e2e-demo.config.json` or in a scene.
