# Compatibility

Three contracts carry a `protocol` number: the plugin manifest, the org config, and the log line format. All are `1` today.

- `protocol` changes only on a breaking change to that contract.
- The hub accepts every protocol in `SUPPORTED_PROTOCOLS` (exported from `@shipseat/hub`). When a new protocol ships, the old one stays supported for at least one minor release line, and `shipseat doctor` warns on plugins still using it.
- Conformance suites run against every supported protocol.
- A package's own version is independent. It states which protocol it speaks in its manifest.
- Ports marked `experimental` in `PORT_SPECS` may change in a minor release. Stable ports change only with a major release.

| Hub | Plugin protocol | Config protocol | Log protocol |
|---|---|---|---|
| 0.1.x | 1 | 1 | 1 |
