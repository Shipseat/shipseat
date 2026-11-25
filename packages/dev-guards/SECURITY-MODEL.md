# Security model: dev-guards

## What it is

A seatbelt. It stops accidents and obvious mistakes by an agent or a tired human. It is **not** a security boundary: anyone who can run commands can bypass it (another shell, a script file, a variable, an alias, `git` through another tool, editing `.claude/settings.json`). Server-side branch protection, required reviews and signed pushes on the git host remain necessary.

## What it writes

| File | When | Content |
|---|---|---|
| `.claude/settings.json` | `install`, `uninstall` | Hook entries it added, each with `_managedBy: "dev-guards"` and `_hook`. Nothing else is modified. |
| `.claude/settings.local.json` | never | Personal settings are never read or written. |
| `.mcp.json` | `mcp-config` | Server entries it added (marked `_managedBy`). Foreign servers and other keys are preserved; a name clash is an error. |
| `.dev-guards/state.json` | `record-result` | Per-session failure counts, a truncated and redacted command (max 200 characters), timestamps. Never command output. |

Every command supports `--dry-run` (where it writes) and prints a manifest of what it changed. Reruns are no-ops.

## What it runs

- Hook scripts run as `node <path relative to the repo>`; the path is derived from where the package is installed and never contains an absolute path.
- `guard-git` and `guard-push` may run `git rev-parse --abbrev-ref HEAD` with a fixed argument array (no shell) and a 5 s timeout, in the project root.
- Nothing else is spawned. No network access. No shell strings are ever executed. The command text under inspection is only parsed, never run.

## Secrets

- MCP servers declare environment variable names only; the generated file holds `${NAME}` references. Literal secrets, absolute paths and unknown keys are rejected before anything is written.
- State and log lines pass through the Shipseat redactor (tokens, keys, emails).
- No secret is read from or written to a file by this package.

## Failure policy

Hooks fail open on malformed input, invalid config, unreadable state or internal errors: the tool keeps working, a warning is logged, and protection is reduced until fixed. This is deliberate (a broken guard must not brick the developer's tool) and is the main reason it cannot be relied on as a control.

## Known gaps

- Heredoc bodies and quoted strings are treated as data, so a command that is built at run time (`eval "$VAR"`, scripts, `xargs git ...`) is not inspected.
- Git aliases (`git config alias.x ...`) can hide a rule's trigger words.
- The rebase rule only blocks rewriting a protected branch that is checked out. Rebasing a feature branch onto a protected one is allowed.
- Secret detection for MCP args is heuristic (known token shapes, long random strings, secret-named options). A short or unusual secret can pass; keep secrets in the environment.
