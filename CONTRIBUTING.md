# Contributing

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Vulnerabilities go through [SECURITY.md](SECURITY.md), never an issue or a pull request.

## How the project is developed

[AGENTS.md](AGENTS.md) holds the binding working rules, for people and agents alike: read it before any change. Planned work lives in [ROADMAP.md](ROADMAP.md).

## Tests

Every change ships with its tests, even a minimal one: unit, integration and end-to-end. All verification runs locally, on the client machine or on the server; there is no remote CI.

Admin UI, in `admin-ui/` (Node 24):
```bash
npm ci
npm run lint
npm run typecheck
npm test
```
`npm test` runs the unit tests (Vitest). `npm run test:integration` and `npm run test:e2e` need a real Incus: they run in `admin` against throwaway containers, under the conditions of [admin.md](docs/admin.md) section 11, with the cleanup of [cleanup.md](docs/cleanup.md).
The UI uses TypeScript 6 (`typescript-eslint` accepts only `typescript` below 6.1) and has no Prettier (it wraps at 80 columns, against the repository's rules).

Screenshots, on the client machine, without the server, against the committed fixtures (fake data only):
```bash
npm run build
npm run screenshots
```
Every page and tab lands in `admin-ui/test-results/screenshots` at 1280 and 390 px wide. Look at both widths after any UI change and fix overflow, sideways scrolling and clipped or misplaced elements. The README screenshots come from the same run ([admin.md](docs/admin.md) section 11).

Scripts: each mechanism with logic in [scripts/](scripts) has its `*-test` next to it, run where its runbook says (for example `python3 scripts/worker-backup-helper-test` on the client machine, [backup.md](docs/backup.md) section 3; the others on the host or in `admin` with `test-lib.sh`, on throwaway containers). Every test removes what it created and only that.

## Secret scanning

A versioned pre-commit hook runs [gitleaks](https://github.com/gitleaks/gitleaks) on the staged changes, with the default rules extended by [.gitleaks.toml](.gitleaks.toml). Enable it once per clone:
```bash
brew install gitleaks
git config core.hooksPath .githooks
```
The hook runs `gitleaks git --pre-commit --staged --redact` with `--config` set to the repository's `.gitleaks.toml`, which `GITLEAKS_CONFIG` and `GITLEAKS_CONFIG_TOML` in the environment cannot replace; it refuses the commit on a finding, and when gitleaks is not installed. `.gitleaks.toml` allowlists only values proven to be false positives (public key fingerprints, the RFC 6455 sample nonce, fake test credentials), each by exact value, within the listed paths; never allowlist a whole file or rule. The Resend rule matches any long `re_…` word (Resend publishes no key format): a snake_case identifier it flags is renamed, never allowlisted.
`scripts/gitleaks-rules-test`, on the client machine, checks that `.gitleaks.toml` reports a random value of each secret format the project handles, that the history and the working tree report nothing, and that the hook refuses a staged key whatever the environment sets: run `scripts/gitleaks-rules-test` before a release.

## Versions and releases

SemVer 2.0.0, one product version in [VERSION](VERSION); the public interface and the increment rules are in [AGENTS.md](AGENTS.md) (“Version”). Every release increments `VERSION`, gets its entry in [CHANGELOG.md](CHANGELOG.md) and the git tag `vX.Y.Z`; deliveries are extracted from the tag, never the working tree.

## Pull requests

One scoped change per pull request, with its tests and the runbook updated in the same change. Before opening it: the local test suites above pass, the screenshots are checked for a UI change, the pre-commit hook is enabled, and the diff carries no installation-specific value.
