# Contributing

Thanks for helping. The rules are the same for every package in this repo.

1. **Licence.** Contributions are under MIT. Sign off every commit (`git commit -s`, the DCO). There is no separate agreement.
2. **Before code.** A new feature starts as an issue and an agreement. A bug fix can arrive directly as a pull request.
3. **Scope.** One topic per pull request. No breaking change without a major version bump.
4. **Acceptance.** Tests for new behaviour. CI green on Linux, macOS and Windows. Logs follow the log contract (`@shipseat/log`); nothing prints directly. Docs updated.
5. **New providers.** Welcome. A provider must pass the conformance suite for its port (`@shipseat/hub/conformance`). The contributor is listed as its maintainer.
6. **Decisions.** The maintainer decides, through `CODEOWNERS`.
7. **Versions.** Semantic versioning, a changelog, and tagged releases. Plugin, config and log contracts carry a `protocol` number; see `docs/compatibility.md`.
8. **Security.** Report privately, see `SECURITY.md`.
9. **Support.** Questions go in issues, free and without a guarantee. Paid integration help is available from the maintainer.

## Development

You need Node 22 or newer and [gitleaks](https://github.com/gitleaks/gitleaks) 8.30 or newer:

| OS | Install gitleaks |
|---|---|
| Windows | `winget install gitleaks.gitleaks` |
| macOS | `brew install gitleaks` |
| Linux | `brew install gitleaks`, or a release binary from the gitleaks releases page |

Then:

```
npm install
npm test
npm run scan:secrets
```

`npm run scan:secrets` checks every commit and the working tree for secrets. Run it before you push. CI runs the same scan on every pull request, and a finding fails the build. A fake credential in a test must not look real: build it at runtime instead of writing it as a literal.

No build step. No shell scripts: use Node APIs for paths, processes and files so it runs on every platform.
