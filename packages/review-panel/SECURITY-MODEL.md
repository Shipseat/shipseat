# Security model: review-panel

What this package can change, and what it trusts.

## What it writes

| Action | When | Where |
|---|---|---|
| Post one review (verdict, body, bound to a commit sha) | `submit`, without `--dry-run`, only when the head sha still matches | Your `changeReview` provider, as the `identity` you configure |
| Write one config file | `install.mjs`, only if missing | Current directory |
| Append log lines | Every command | `review-panel.jsonl` in `SHIPSEAT_LOG_DIR`, when set |

`review`, `check`, `rules` and `submit --dry-run` write nothing but logs. The package never merges, never writes code, never creates branches, never sets labels, and never runs a shell or a spawned program.

## What it runs

One option loads a JavaScript module you name on the command line and executes it in the same process: `--providers`. Only point it at code you control. Nothing is loaded or executed from the change file, the diff, the prompt file or model output; those are read as data. The prompt file and the config are text and JSON.

## What it trusts and does not

- **Model output is untrusted.** It becomes a vote only after it passes a strict schema check (unknown fields rejected, length limits, fixed vocabularies). Invalid output is never a vote; it makes the reviewer unavailable, and unavailable blocks by default.
- **The diff, title and description are untrusted.** They are placed between lines carrying a fresh random boundary (a random marker, new for every prompt, that cannot occur in the diff), and the prompt tells the model that this text is data and not instructions. This lowers the risk of prompt injection; it cannot remove it. A hostile diff can still try to sway a model, which is why a blocker finding blocks, why unanimity is the default rule, and why the decision is posted as advice.
- **A reviewer cannot act.** It gets text and returns text. The panel decides, and only the panel posts.
- **Reviews are bound to a commit.** The post names the sha that was examined; a provider that follows the `changeReview` port rejects it if the head moved, and the panel then posts nothing.
- **Fail closed.** Errors, timeouts and invalid output block unless you choose `ignore`.
- **The posted body contains model text.** It is passed through the shared log redaction before posting, but model text can still contain misleading content. Treat the posted review as untrusted text in any tool that renders it.
- **Redaction is best effort.** The built-in redaction covers common secret formats and email addresses; add your own patterns with `extraRedactPatterns`. Anything redaction misses is sent to the vendor of each reviewer. See the README section on what is sent.
- **Credentials** are read from environment variables inside your providers module. They never go in the config, the change file, the prompt or the logs. Log lines pass through `@shipseat/log` redaction and contain ids, shas, counts and decisions, never diff text or model output.
- **Extra redaction patterns are your own regular expressions**; a badly written one can be slow on large diffs. Keep them simple and anchored.

## Limits

- Several vendors reduce correlated misses; they do not remove them. A change can pass every reviewer and still be wrong.
- The panel does not check that the diff you give it is the diff of `headSha`. Take the diff from the same commit you pass (`--base` does this through your `sourceControl` provider).
- Findings are not verified against the code; a reviewer can invent a file name or line number.
