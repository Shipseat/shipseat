# Security model: night-train

night-train runs a program you configure, on your machine, with nobody watching, and writes to your tracker, source host and chat. Read this before enabling it.

## What it does on your behalf

- Spawns the worker command and the verify commands (`child_process`, fixed argument arrays, no shell).
- Claims and updates items and comments in the tracker.
- Creates branches, commits files and opens a change in the source host.
- Sends notifications.
- Creates and removes one lock file, and removes its own temporary directories.

## What it never does

- Never writes to the base branch or any `protectedBranches` name; a work branch with a protected name is refused.
- Never merges. It does not call `merge` on the review provider.
- Never retries an item more than `maxAttempts` times, or runs outside its window, above its quota ceiling, with the kill switch file present, or while another run holds the lock.
- Never passes your environment to the worker. Only a small base set (`PATH`, `HOME`, `TEMP` and similar) and the names in `worker.env` are passed.
- Never logs the worker's environment or its full output. Only the last error line of a failing command is logged and put in the item comment, through the Shipseat logger, which redacts keys, tokens and email addresses. A worker should not print secrets on its last line.

## What it cannot protect you from

The worker is trusted code. A worker that runs a model with shell access can read and change anything the operating system account can. Verify commands are the same. night-train cannot sandbox them.

The operator is responsible for:

- Running it in a disposable checkout, a container or a throwaway machine.
- Giving it an account and tokens that can only do the job: branch and change creation, not admin rights and not merge rights on protected branches. Branch protection on the source host should be on regardless.
- Putting only the variables the worker needs in `worker.env`. Each one is visible to the worker and to every verify command.
- Keeping the lock file and stop file on storage only the runner can write.
- Reviewing every delivered change. Delivery is a request for review, not a decision.

## Failure containment

- A worker that hangs is killed (with its child processes) at `worker.timeoutMs`.
- Report files from the worker are untrusted input. They are parsed as JSON and checked against a schema; file paths in `filesChanged` that leave `repoDir` are rejected.
- A failure after the claim counts as a failed attempt and releases the claim (or moves the item to `needs-human` at the limit). If the process itself is killed, or a provider fails while the claim is being given back, the item stays claimed and `release <item>` gives it back.
- If the status store cannot be written, the run exits 1 and logs `night-train.status.fail`.

## Emergency stop

Create the file named by `stopFile` (default `.night-train/STOP`). Every later run skips at the first gate. Remove the file to resume. A run already in progress finishes its current attempt.
