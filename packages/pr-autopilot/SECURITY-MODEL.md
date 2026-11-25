# Security model: pr-autopilot

This package can label changes, send notifications, run a configured program and, if you turn it on, merge. This page says what it protects against, what it does not, and what you must still do.

## This loop is not a security boundary

Branch protection on the server is required: required status checks, required reviews from people or accounts that are not the author, restricted push rights, and no bypass for the merging account. The loop's rules are a second line of defence and a convenience. If the loop has a bug, a wrong config or a compromised credential, only server-side rules still stand.

## What it does by default

- `autoMerge` is `false`. It never calls `merge` unless the config says `true`. The default config, the installer's starter config and the example config all leave it off.
- Dry run is the default for `step` and `watch`. Nothing is written, labelled, sent, run or merged without `--execute`.

## Controls when auto-merge is on

| Control | What it prevents |
|---|---|
| Config validation fails when the reviewer identity equals the author identity | A change approved by the account that wrote it. |
| Approvals from the author identity never count, even if the provider reports them | The same, through a mis-set reviewer. |
| Reviews are bound to a head sha; older approvals are ignored; a push resets review state | Approving one version and merging another. The merge call also carries the reviewed sha so the provider can refuse if the head moved. |
| `requiredApprovals` distinct approvers | A single reviewer account being enough, when you want two. |
| `mergeBranches` | Merging into a branch you did not list. |
| `denyPaths` | Automatic merge of files that always need a person (workflows, migrations, secrets config). A missing file list also blocks the merge. |
| `holdLabel` | A human freezing one change. |
| `maxFixAttempts` | A fixer that loops forever. After the limit the change goes to `needs-human` and the loop stops for it. |
| Revision-checked state | Two loops acting on the same change. |
| `stopFile` | One file that halts every action, checked on every pass. |
| Provider without `merge` | The loop cannot merge at all and stops at `ready-to-merge`. |

## The fixer

The fixer is a program you choose, run with a fixed argument list and no shell, a timeout, and an environment that contains only the variable names in `fixer.env` plus `PR_AUTOPILOT_CHANGE`, `PR_AUTOPILOT_SHA` and `PR_AUTOPILOT_REASON`. Your other environment variables, including any keys, are not passed on. Add a name to `fixer.env` only if the fixer needs it.

The fixer's output is logged as a short tail through the log redactor. It can still print something sensitive that does not match a known secret pattern, so do not let the fixer print secrets.

Treat the fixer as code that writes to your repository: the loop does not inspect what it pushes. Checks, review and `denyPaths` are what judge the result.

## Credentials

The identities in the config are labels. The loop never reads, stores or logs credentials; the providers module owns them, normally from environment variables. Use a different credential for each of the author, reviewer and merger roles, with the smallest rights each needs. A merger credential that can bypass branch protection defeats the point of this page.

## What can still go wrong

- The observer reports checks as passing when they are not, or hides changed files. The loop trusts the observer. Make required checks a server rule as well.
- A reviewer account is compromised or approves carelessly. The loop cannot tell.
- `denyPaths` is incomplete for your repository. Review it when the layout changes.
- A fixer weakens a test so checks pass. A second approver and `denyPaths` on test configuration reduce this; they do not remove it.
- The kill switch is a file on one machine. A loop running elsewhere does not see it. Run one loop per state key, or put the file where all loops look.
- Changes already merged are not reverted by the loop. Reversal is a human decision.

## Reporting a problem

Report a security problem with this package privately to the repository maintainers instead of opening a public issue. See `SECURITY.md` at the repository root if it exists.
