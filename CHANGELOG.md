# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [semantic versioning](https://semver.org/).

## [Unreleased]

### Added

- Flaky-test guard: the related tests run twice before mutating; tests that pass once and fail once are listed as flaky and left out of the score (`--no-flaky-guard` to run once).
- Weak-assertion detector: related tests with no assertions, only snapshots, only existence checks or only constants are listed, and named as the likely cause next to survivors. In `--json` as `weak`.
- Mutant cache in `~/.cache/testlies`: unchanged mutants reuse their result, so re-runs after strengthening tests only test what those tests cover (`--no-cache`, `TESTLIES_CACHE`). `counts.cached` and `cached` per mutant in `--json`.
- `testlies`: diff-scoped mutation testing for vitest and jest with zero configuration; `--all`, `--base`, `--commits`.
- 8 mutators: boundary, equality, logical, arithmetic, boolean, return value, conditional and call removal.
- Test honesty score, decorative tests, survivors with the original and mutated line and the tests that passed; possibly-equivalent marking.
- Runs in temporary copies with a worker pool; the working tree and git state are never changed.
- `--json` (with schema), `--markdown`, `--html`, `--card`, `--badge` (shields.io endpoint), `--fix-prompt` (with .env redaction), `--min-honesty`, `--allow-failing`.
- Likely agent-written vs other tests split from commit trailers.
- GitHub Action that keeps one pull request comment up to date.
