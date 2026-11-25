# @shipseat/dev-guards

Opt-in safety hooks and shared tool configuration for AI-assisted development in a repo.

> Status: `reference`. See `shipseat-plugin.json` for the role and the platforms it is tested on.

**Hooks are a seatbelt, not a security boundary.** A determined agent or human can bypass them (another shell, a script file, an alias, editing the settings). Server-side branch protection on your git host remains necessary.

## The problem

Coding agents and tired humans run destructive git commands, keep pushing after the tests have failed several times in a row, and every developer configures their tools differently. One bad `git push --force` to the main branch or one `git reset --hard` over a day of uncommitted work costs more than any hook costs to install.

## What it does

- **`guard-git`** (PreToolUse on Bash): blocks dangerous git commands, with a reason that tells the agent what to do instead. It understands compound commands (`&&`, `||`, `;`, `|`, `$(...)`, backticks, newlines, `bash -c "..."`), respects quotes, so `echo "git push --force"` is allowed and `ls && git push --force origin main` is blocked, and sees through `git -C dir`, `git -c k=v` and env prefixes.
- **`record-result`** (PostToolUse on Bash): records pass or fail of test and build commands per session in `.dev-guards/state.json` (counts, truncated command, timestamps; never output).
- **`guard-push`** (PreToolUse on Bash): blocks `git push` once a session has `maxFailuresBeforePushBlock` consecutive test failures. A passing run resets the count.
- **`mcp-config`**: generates and idempotently merges a repo `.mcp.json` from a declarative server list.
- **`install` / `uninstall`**: writes (and removes) only the hook entries you pick, in `.claude/settings.json`.
- **`check`**: prints the `guard-git` verdict for a command, for humans and docs.

Hooks speak the Claude Code hook protocol today: one JSON object on stdin, exit `0` allows, exit `2` blocks with the reason on stderr (a Shipseat log line). Another tool needs a small adapter that turns its own call into that JSON and reads the exit code. Malformed input, an invalid config or an unreadable state file fails open: the hook exits `0` and only logs a warning. So an invalid config silently disables protection; run `check` after editing the config (it reports the config error) and do not rely on the hooks alone.

### Rules blocked by `guard-git`

| Rule id | Blocks | Safe sibling that stays allowed |
|---|---|---|
| `force-push` | `--force`, `-f`, `+refspec` to a protected branch (see `blockForcePush`) | `--force-with-lease` on a feature branch |
| `push-protected` | any push to a protected branch, `--all`, `--mirror`, deleting a protected branch | pushing a feature branch |
| `reset-hard` | `reset --hard` | `reset --soft`, `reset --mixed` |
| `clean-force` | `clean -f` (and `-fd`, `-xdf`, `--force`) | `clean -n`, `clean --dry-run` |
| `discard-all` | `checkout .`, `checkout -- .`, `restore .` (any `.` or `:/` path) | `restore --staged .`, naming files |
| `branch-force-delete` | `branch -D`, `-d -f` | `branch -d` |
| `no-verify` | `--no-verify`, `--no-gpg-sign`, `commit -n` (short for `--no-verify`) anywhere | `push -n` (dry run) |
| `rebase-protected` | `rebase` while a protected branch is checked out (rewriting it) | `rebase --abort`, `--continue`, rebasing on a feature branch |
| `config-user` | writing `user.*` in git config | reading it |
| `filter-branch` | `filter-branch` | |
| `reflog-expire` | `reflog expire --expire=now` | default expiry |
| `gc-prune` | `gc --prune=now` | `gc` |

Force push is controlled by `blockForcePush`, not by `rules`: there is no `rules.force-push` switch. `push-protected` (a plain push to a protected branch) is a `rules` entry and stays on its own. `--force-with-lease` is allowed by default; with `blockForcePush: "all"` every kind of force push is blocked on every branch, and with `"off"` the force-push rule is skipped (`push-protected` still applies). When a push names no branch, the checked-out branch is used; if it cannot be determined, a force push is blocked and a plain push is allowed.

## Quick start

The paths below assume the Shipseat checkout is the current repo. To protect another repo, run the install script from the Shipseat checkout and point it at that repo with `--dir` (checked against `src/commands.mjs`: `install`, `uninstall` and `mcp-config` take `--dir <repo>`, default the current folder):

```
node <path-to-shipseat>/packages/dev-guards/install.mjs --dir <repo> --hooks guard-git,guard-push,record-result
```

In the current repo:

```
node packages/dev-guards/install.mjs --hooks guard-git,guard-push,record-result --dry-run
node packages/dev-guards/install.mjs --hooks guard-git,guard-push,record-result
```

Nothing is installed unless you name it with `--hooks`. `--dry-run` prints the exact entries and the files it would write. A rerun changes nothing and says so. Add `.dev-guards/` to the target repo's `.gitignore` by hand (it holds per-session state); install does not do it.

Try a verdict without installing anything:

```
node packages/dev-guards/src/cli/check.mjs "ls && git push --force origin main"
```

## Example

`examples/example.mjs` judges a few commands for a made-up shop repository and walks the failure counter to the push-block limit:

```
node packages/dev-guards/examples/example.mjs
```

`examples/dev-guards.config.json` is a complete, valid configuration for the same shop, including one MCP server.

### MCP servers

List servers in `dev-guards.config.json` under `mcpServers` (name, command, args, and env variable names only), then:

```
node packages/dev-guards/src/cli/mcp-config.mjs --dry-run
node packages/dev-guards/src/cli/mcp-config.mjs
```

Entries are written with `"_managedBy": "dev-guards"` and `${NAME}` references for env. Servers you added yourself are never changed or removed; a name clash is an error. Entries that contain an absolute path, or a value that looks like a secret (token patterns, long random strings, values of secret-named options), are refused.

## Configuration

`dev-guards.config.json` in the repo root. Unknown keys are rejected. Every key is optional.

| Setting | Default | Meaning |
|---|---|---|
| `protectedBranches` | `["main", "master"]` | Branch names the push, force-push and rebase rules protect |
| `blockForcePush` | `"protected"` | `protected`: plain force to protected branches; `all`: any force push including `--force-with-lease`; `off` |
| `rules` | all `true` | Per-rule switches, keyed by rule id from the table above (not `force-push`) |
| `testCommandPatterns` | `npm test`, `node --test`, `pytest`, `go test`, `cargo test`, `dotnet test`, `make test` | Regular expressions matched against each simple command (env prefixes and `sudo`/`env` removed), so anchor them with `^` |
| `maxFailuresBeforePushBlock` | `3` | Consecutive failures in a session that block `git push` |
| `pushExemptBranches` | `[]` | Branches `guard-push` lets through even after failures |
| `stateDir` | `".dev-guards"` | Relative directory for `state.json` |
| `mcpServers` | `[]` | `{ name, command, args?, env? }` entries for `mcp-config` |

The project root is `CLAUDE_PROJECT_DIR` if set, else the `cwd` in the hook input, else the working directory. Command flags: `--dir <repo>`, `--dry-run`, `--pretty`, `--config <file>` (`mcp-config`, `check`), `--hooks a,b` (`install`, `uninstall`), `--branch <name>` (`check`).

## How it fits

The commands run under `shipseat run dev-guards <command>` (see the root `README.md` for the CLI; arguments for the plugin go after `--`). The hooks are standalone Node scripts (`hooks/guard-git.mjs`, `hooks/record-result.mjs`, `hooks/guard-push.mjs`) that Claude Code, or any tool that speaks the same stdin/exit-code protocol, runs directly. All output is Shipseat log lines (`@shipseat/log`). It provides and requires no provider ports.

## Upgrade and uninstall

`install` writes only `.claude/settings.json` entries (each marked with `_managedBy` and `_hook`; the command is `node <path relative to the repo>`) and never touches `.claude/settings.local.json`. After moving or upgrading the package, rerun `install --hooks ...` and the existing entries are updated in place.

```
node packages/dev-guards/src/cli/uninstall.mjs --dry-run
node packages/dev-guards/src/cli/uninstall.mjs            # all of its entries
node packages/dev-guards/src/cli/uninstall.mjs --hooks guard-push
```

`uninstall` removes only hook entries it added. Delete `.dev-guards/` to drop the recorded state. To remove the MCP entries it wrote (the ones marked `_managedBy: "dev-guards"`), rerun `mcp-config` with an empty `mcpServers` list; servers you added yourself are still left alone.

## More

- [`docs/operations.md`](docs/operations.md)
- [`SECURITY-MODEL.md`](SECURITY-MODEL.md)
