# @shipseat/review-panel

Several independent model reviewers look at one change; a configurable rule turns their verdicts into one decision.

> Status: `reference`. See `shipseat-plugin.json` for the role and the platforms it is tested on.

## The problem

One model reviewer misses things, and one vendor is a single point of failure. Teams that merge changes with agent help want two or more reviewers, possibly from different vendors, and a clear written rule for what their votes mean. Without one, "the bot approved" can mean anything, including "the bot timed out and we merged anyway".

## What it does

- Sends one change (title, description, diff) to every configured reviewer at the same time, with a concurrency cap and a per-reviewer deadline.
- Redacts secrets and email addresses from the diff, title and description before anything leaves your machine, plus any patterns you add. The built-in redaction replaces: email addresses; keys starting `sk-`; GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_` and `github_pat_`); Slack tokens (`xox...`); npm tokens (`npm_`); AWS access key ids (`AKIA...`); JWTs; `Bearer` and `Basic` credentials; private key blocks; secret query parameters in URLs (`access_token`, `token`, `api_key`, `apikey`, `key`, `secret`, `signature`, `sig`, `password`); and the password in `user:password@host` URLs. Nothing else is recognised.
- Accepts only a strict verdict from each reviewer: `approve`, `request-changes` or `comment`, a short summary and a list of findings. Anything else is invalid output. A *repair* is a second request to the same reviewer that quotes the validation error and asks for a corrected JSON reply; one repair is allowed by default (`repairAttempts`).
- Combines the verdicts with one rule: `unanimous`, `majority`, `any-block`, `quorum` or `weighted`. The result is `approve`, `block` or `needs-human`.
- Fails closed: a reviewer that errors, times out or returns invalid output is `unavailable`, and by default that blocks.
- Binds the review to the head commit. If the change moved on while the reviewers were working, the review is rejected as stale and nothing is posted.

Reviewers only judge. They never write code, merge, or act; this package never merges.

**Model review is advice with a rule on top, not proof.** Reviewers can all be wrong in the same way. Using reviewers from different vendors lowers the chance of correlated misses but does not remove it. Keep a person responsible for what ships.

### What is sent to each vendor

Each reviewer's provider receives: the prompt text (from [`prompts/review.md`](prompts/review.md) or your `promptFile`), the change title, the change description and the diff, all after redaction, plus the model name and the reviewer role. Nothing else is sent: no file outside the diff, no config, no environment. Decide per vendor whether that is acceptable for your code, and use `extraRedactPatterns` for anything that must never leave (customer ids, internal hostnames).

## Quick start

### Before you start

- Node 22 or newer.
- Run `npm install` once at the repository root.
- Commands are shown as `node src/cmd/<name>.mjs ...`, run from the package directory, `packages/review-panel`.
- `shipseat run review-panel <command> -- <args>` runs the same commands, in the folder you start it from, so relative paths mean the same as with `node`. After the root `npm install`, `npx shipseat` works anywhere inside the repository: it uses the nearest `shipseat.config.json`, which is the one at the repository root unless you add your own (see the root `README.md`).
- Add `--pretty` to the `shipseat` command for readable output: `npx shipseat --pretty run review-panel example`. Only `shipseat` accepts it. The package commands reject it as an unknown option.
- `node install.mjs` writes `review-panel.config.json` into the current directory, only if it is missing. Its own run of the example uses in-memory providers.
- Terms. A *change* is a pull request or merge request. The *head sha* is the id of the newest commit on the change; a review is tied to the head sha it was made on. A *port* is a named interface from `@shipseat/hub` (for example `llm`) that your provider implements. A *reviewer* is one model, reached through an `llm` provider. `needs-human` is a decision meaning the panel will not decide and a person must look.

### Install and run the example

Run from the repository root, or from any folder where you want the starter config, with the path to this package: `install.mjs` writes into the current folder.

```
node packages/review-panel/install.mjs --dry-run   # lists every change it would make
node packages/review-panel/install.mjs
```

`install.mjs` writes a starter `review-panel.config.json` in the current directory if none exists, then runs the bundled example. The starter config names the example providers `alpha` and `beta`; replace them with your own (see below).

## Example

Run the bundled example (two scripted in-memory reviewers and an in-memory change store; no network, no accounts):

```
node src/main.mjs
```

The CLI form is `npx shipseat run review-panel example`. It approves and posts one review, then moves the head commit and shows the same review rejected as stale.

The same flow with the commands, from `packages/review-panel`:

```
node src/cmd/check.mjs  --config examples/review-panel.config.json --providers examples/providers.mjs
node src/cmd/review.mjs --config examples/review-panel.config.json --providers examples/providers.mjs --change examples/change.json --diff-file examples/change.diff
node src/cmd/submit.mjs --config examples/review-panel.config.json --providers examples/providers.mjs --change examples/change.json --diff-file examples/change.diff --dry-run
node src/cmd/rules.mjs
```

### Commands

| Command | What it does |
|---|---|
| `review` | Run the panel on `--change <json file>` and a diff (`--diff-file <file>`, or `--base <ref>` to ask the `sourceControl` provider for `diff(base, headSha)`). Prints and logs the decision. |
| `submit` | Review, then post the combined result with `changeReview.submitReview`, bound to the head sha, as the configured `identity`. `--dry-run` posts nothing. |
| `rules` | List the decision rules with a one-line description. |
| `check` | Validate the config, the prompt file, and (with `--providers`) that every reviewer's provider exists and has the `llm` port shape. |

All commands take `--config <file>` (default: `review-panel.config.json` in the current directory, or the defaults when that file is absent). `review`, `submit` and `check` take `--providers <module>`.

Exit codes: `0` approve (or check ok), `1` error, `2` block, `3` needs-human, `4` stale (nothing posted).

### The change file

```json
{ "id": "1", "headSha": "c000002", "title": "Apply a discount code to an order", "body": "optional description" }
```

`id` is the change id in your `changeReview` provider; `headSha` is the commit the diff was taken at.

### The providers module

No vendor is built in. You write a small module that returns your clients:

```js
export async function createProviders({ config, log }) {
  return {
    llm: { vendorA: new VendorAClient(), vendorB: new VendorBClient() }, // each implements the `llm` port
    changeReview: myChangeReview,   // needed by submit
    sourceControl: mySourceControl, // only for --base
  };
}
```

Each reviewer's `provider` is a key of `llm`. Read API keys from environment variables inside your clients; never put them in the config. `examples/providers.mjs` is a complete example using the in-memory model from `@shipseat/hub/memory`.

The `llm` port has one method, `complete({ model, system, messages, validate, signal })`. `validate` is the strict verdict check and `signal` is an `AbortSignal` that fires at `timeoutMs`. It returns `{ output, usage }`, where `output` is the verdict object (or a JSON string of it). The panel validates `output` itself, so calling `validate` inside your client is optional.

A minimal client:

```js
class VendorAClient {
  async complete({ model, system, messages, signal }) {
    // Call your vendor with model, system and messages; stop when signal aborts.
    const text = await callVendorA({ model, system, messages, signal });
    return { output: text, usage: { inputTokens: null, outputTokens: null } };
  }
}
```

`callVendorA` stands for your own code. The reply must be the verdict JSON: `{ "verdict": "approve", "summary": "...", "findings": [] }`. See `MemoryLlm` in `@shipseat/hub/memory` for a complete in-memory version.

## Decision rules

| Rule | Approve when | Block when | Needs a human when |
|---|---|---|---|
| `unanimous` | every available reviewer approves | any asks for changes | nobody asks for changes but someone only commented |
| `majority` | more than half of the available reviewers approve | not a majority and someone asks for changes | exactly half approve (tie), or not a majority and nobody asks for changes |
| `any-block` | nobody asks for changes | any asks for changes | never |
| `quorum` | at least `quorum` approve | fewer approve and someone asks for changes | fewer approve and nobody asks for changes |
| `weighted` | the weight of approvals is above `threshold` | the weight is below `threshold` and someone asks for changes | the weight equals `threshold` (tie), or is below it and nobody asks for changes |

Weights come from `weights[id]`, then the reviewer's own `weight`, then 1.

Two rules apply on top of every rule:

- A finding with severity `blocker` blocks, even from a reviewer who approved. Turn this off with `blockerOverrides: false`.
- An unavailable reviewer follows `onUnavailable`: `block` (default) blocks the decision; `ignore` drops that reviewer and decides on the rest (and says so in the reasons); `retry-then-block` asks that reviewer once more, then blocks if it is still unavailable.

A `comment` verdict is a vote that neither approves nor blocks. A diff larger than `maxDiffBytes` is never truncated; the panel returns `needs-human` and calls no reviewer.

## Configuration

`review-panel.config.json`. Unknown keys are rejected; every key has a default.

| Setting | Default | Meaning |
|---|---|---|
| `reviewers` | `[]` | List of `{ id, provider, model, role?, weight? }`. `provider` is a key in the `llm` map your providers module returns. `role` is a label put in the prompt. |
| `rule` | `"unanimous"` | One of `unanimous`, `majority`, `any-block`, `quorum`, `weighted`. |
| `quorum` | `2` | Approvals needed by the `quorum` rule. Must not exceed the reviewer count. |
| `weights` | `{}` | Map of reviewer id to positive weight; wins over the reviewer's own `weight`. |
| `threshold` | `1` | `weighted`: approval weight must be strictly above this. |
| `onUnavailable` | `"block"` | `block`, `ignore` or `retry-then-block`. |
| `repairAttempts` | `1` | Extra tries after invalid output; the reviewer is told what was wrong. |
| `maxDiffBytes` | `200000` | Larger diffs give `needs-human` without calling a reviewer. |
| `timeoutMs` | `120000` | Deadline per reviewer, covering all its attempts. |
| `concurrency` | `4` | Reviewers running at once. |
| `blockerOverrides` | `true` | A blocker finding blocks under every rule. |
| `promptFile` | `null` | Path to your own prompt template; default is the bundled [`prompts/review.md`](prompts/review.md). Must contain `{{diff}}` and `{{boundary}}`. `{{boundary}}` becomes a random marker, new for every prompt, that cannot occur in the diff. Put it on lines before and after `{{diff}}` (the bundled prompt uses `BEGIN` and `END` lines) so the model can tell the diff text, which is data, from your instructions. Other placeholders: `{{role}}`, `{{changeId}}`, `{{headSha}}`, `{{title}}`, `{{body}}`. |
| `extraRedactPatterns` | `[]` | Regular expression sources (applied globally) replaced with `[redacted]` before sending, in addition to the built-in secret and email redaction. |
| `identity` | `"review-panel"` | Label of the account the review is posted as. |

## How it fits

Runs under `shipseat run review-panel <command>`. Needs the `llm` and `changeReview` ports, and `sourceControl` only for `--base`; see `requires` in `shipseat-plugin.json`. Logs follow the Shipseat log contract: `review-panel.review`, `reviewer.verdict`, `reviewer.unavailable`, `redact.applied` (a count, never the matches), `panel.decision`, `diff.too-large`, `submit.stale`, `submit.dry-run`.

## Upgrade and uninstall

`install.mjs` creates one file: `review-panel.config.json` in the directory you run it from, and only if it is missing. Rerunning it changes nothing and says so. To uninstall, delete that file and the package folder. Nothing else is written outside the logs directory you configure for Shipseat.

## More

- [`docs/operations.md`](docs/operations.md)
- [`SECURITY-MODEL.md`](SECURITY-MODEL.md)
