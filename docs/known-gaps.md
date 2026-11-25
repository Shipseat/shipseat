# Known gaps (protocol 1 is a draft until a real provider exists)

An independent adversarial review of the contracts produced a long list. The cheap and clearly right items are fixed. These are real, understood, and deliberately deferred until a second implementation shows the right shape. Until then every package is `0.x` and breaking changes are expected.

## Ports
- **Idempotency.** Side-effecting methods (`createItem`, `addComment`, `openChange`, `notify`, `complete`, `provision`) have no `idempotencyKey`. After a timeout a caller cannot know whether retrying duplicates the effect. `ProviderError.outcome` records `unknown` for this case, but nothing consumes it yet.
- **Claim leases.** `claim` has no expiry or fencing token. A crashed worker leaves an item claimed. A future package will add leases on top of the port rather than change the port.
- **Request objects.** Some methods take positional arguments (`getItem(id)`, `resize(name, size)`). Adding options in protocol 2 may break them.
- **Typed revisions.** `getRef` accepts a branch name or a commit sha without a type tag.
- **Capability-specific schemas.** `draft`, `threads`, `structured-output`, `streaming` are declared but do not yet change method contracts, and there is no conformance test that an unclaimed feature is refused with `unsupported`.
- **LLM validation.** `complete({ validate })` takes a function, which cannot cross a process boundary. The plan is a serializable schema passed to the provider plus caller-side validation.
- **Compute.** Provisioning is modelled as immediate. Real clouds return operations. The port is marked `experimental`.
- **Work item states.** The five states have no transition rules or native-status mapping.
- **Status store.** No `delete`.

## Protocol evolution
- Port specs are not keyed by protocol (`PORT_SPECS[1]`). Conformance suites do not take a protocol argument. Negotiating one protocol across config, plugin and provider is not implemented; today each is checked against the same fixed list.

## Security
- Plugins are trusted code. Validation is not sandboxing. There is no signature or integrity check on plugin directories.
- The logger writes with synchronous appends and follows symlinks in the log path.
- `readStatus` reads whole log files without a size limit and trusts their content.

## Package-level gaps

- `changeReview` has no check status, file list, mergeability, change listing or request-review call. `pr-autopilot` takes an extra `observer` object from its providers module for these; a future port revision should absorb them.
- `sourceControl` has no working-tree call. `night-train` uses an optional `checkWorkingTree()` hook; when it is absent that gate is skipped.
- `night-train`: a change opened before a later step fails is not closed automatically.
- `pr-autopilot`: state is written before actions run, so a crash in between can lose a notification or label.
- `review-panel`: the single retry under `retry-then-block` is fixed, not configurable.
- `runner-pool`: depends on the experimental `compute` port; `resize` is not implemented.
