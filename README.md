# testlies

**Find out how many of your tests would still pass on broken code.** testlies breaks small parts of the code you changed on purpose (mutation testing), runs the related vitest or jest tests, and gives you one honest number plus the tests that caught nothing.

```
$ testlies --all

testlies: 3 files, 17 mutants, vitest

  Test honesty    59%   ████████████░░░░░░░░   (10 of 17 mutants caught)

  Decorative tests (ran, passed on broken code, caught nothing)
    cart.test.ts › "cart calculates total"       related to 14 mutants, caught 0
    cart.test.ts › "cart checks free shipping"   related to 14 mutants, caught 0

  Weak assertions (these tests can't catch a wrong value)
    cart.test.ts › "cart calculates total"       only asserts on constants (like expect(true).toBe(true))
    cart.test.ts › "cart checks free shipping"   no assertions

  Worst survivors
    src/cart.ts:11   total = total + lineTotal(item.base, item.qty);     →  total = total - lineTotal(item.base, item.qty);   2 tests passed (likely cause: weak assertions)
    src/cart.ts:13   return total;                                       →  return undefined;   2 tests passed (likely cause: weak assertions)
    src/cart.ts:17   return cartTotal(items) > 100 && items.length > 0;  →  return undefined;   2 tests passed (likely cause: weak assertions)
    and 4 more (--details)
```

<sub>Real output on the test suite's fixture shop: two tests call the cart code but assert nothing about it.</sub>

<p align="center">
  <img src="docs/images/card.png" width="49%" alt="Share card: test honesty 59%, 2 decorative tests, 10 of 17 mutants caught">
  <img src="docs/images/report.png" width="49%" alt="HTML report: decorative tests, weak assertions and survivors">
</p>

```bash
npm install -g testlies-cli    # installs the `testlies` command (Node 22.18+); or run once: npx testlies-cli
cd your-project && testlies
```

## What it shows you

- **Test honesty:** the share of deliberately broken versions of your code that at least one test caught. Coverage says code ran; honesty says a test would notice if it were wrong.
- **Decorative tests:** tests that ran against 3 or more broken versions and caught none. Usually a missing assertion, an assertion on a mock, or `expect(x).toBeDefined()`.
- **Survivors:** each break that got through, as the original line, the broken line, and the tests that passed anyway, with the likely cause when one of those tests has weak assertions.
- **Weak assertions:** tests that can't catch a wrong value at all, read from their source: no assertions, only snapshots, only `toBeDefined`/`toBeTruthy`, or only assertions about constants (`expect(true).toBe(true)`).
- **No blame on flaky tests:** before mutating, the related tests run twice. A test that passes once and fails once is listed as flaky and left out of the score, so a random failure never counts as a catch.
- **Fast re-runs:** results are cached per mutant, keyed by the mutated file, the mutation and the tests that ran. After you strengthen a test, only mutants those tests cover run again (`--no-cache` to re-run all).
- **Only what you changed:** by default the lines changed since your default branch (committed or not), so it runs in seconds on a pull request.
- **A loop back to your agent:** `--fix-prompt` writes a prompt listing every survivor, for Claude Code, Codex or any coding agent.

## Privacy and safety

- Runs on your machine, fully offline. No telemetry.
- **Your working tree is never changed.** Mutants run in temporary copies, which are deleted afterwards. The tests check that `git status` is identical after every run.
- Test runner caches are written inside those copies, not into your `node_modules`. testlies' own result cache lives in `~/.cache/testlies` (`TESTLIES_CACHE` to move it) and holds only mutant results: statuses and test names, no code.
- The fix prompt never contains values from your `.env` files.
- The share card shows only your numbers: no repository name, paths or code.

## Supported

- **Runners:** vitest (4 and 5) and jest (29 and 30), detected from `package.json`. No configuration.
- **Code:** JavaScript and TypeScript, including JSX (`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.mts`, `.cts`).
- **Package managers:** npm and pnpm installs (verified); yarn and bun when they create a `node_modules` folder. Yarn Plug'n'Play isn't supported.
- **Mutators:** relational boundary (`>` → `>=`), equality (`===` → `!==`), logical (`&&` → `||`), arithmetic (`+` → `-`, `*` → `/`), boolean literals, return values (`return x` → `return undefined`), conditions (`if (c)` → `if (true)` / `if (false)`) and call removal. Types, imports, logging calls and string concatenation are never mutated.

## In pull requests

```yaml
# .github/workflows/testlies.yml
name: testlies
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  testlies:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - uses: git-ishaan/testlies@main
        with:
          min-honesty: 70
```

It mutation-tests only the lines the pull request changes, posts one comment with the score and survivors, and edits it on every push. `min-honesty` fails the job below that percentage, so you can set a floor for new code without touching legacy code.

## Configuration

Flags only: `--all`, `--base <ref>`, `--commits <n>`, `--max-mutants <n>` (default 150, sampled evenly and deterministically), `--min-honesty <n>`, `--allow-failing <regex>`, `--details`, `--json`, `--markdown`, `--html`, `--card`, `--badge`, `--fix-prompt`, `--out-dir`, `--plain`, `--workers <n>`, `--runner`. Add `// testlies-ignore-next-line` above a line to skip it. Every flag is in the [usage guide](docs/guide.md).

**Badge:** `testlies --all --badge` writes `testlies-badge.json` for a [shields.io endpoint badge](https://shields.io/badges/endpoint-badge); commit it (or publish it from CI) and point `https://img.shields.io/endpoint?url=…` at it.

## How it works

1. Finds the changed lines (`git diff` against the merge base with your default branch, plus uncommitted and untracked files) and parses them with Babel.
2. Creates one mutant per mutation site, copies the project into a few temporary folders (one per CPU core minus one), and runs the baseline: the related tests must pass before anything is broken.
3. For each mutant, applies it in a copy and runs only the related tests (`vitest related`, `jest --findRelatedTests`). A failing test catches it; a run slower than twice the baseline plus 2 seconds counts as caught; code that no longer loads is invalid and left out of the score.

Design decisions are in [docs/decisions.md](docs/decisions.md); the Phase 0 check on real repositories is in [docs/phase0.md](docs/phase0.md).

## Compared with alternatives

| Tool | What it does | What testlies adds |
|---|---|---|
| [Stryker](https://stryker-mutator.io/) | Full-featured mutation testing for JS/TS, C#, Scala | One command with no configuration, diff-scoped by default, a single score, named decorative tests, a prompt for your agent |
| [PIT](https://pitest.org/) | Mutation testing for Java | JavaScript and TypeScript |
| Coverage (c8, istanbul) | Which lines ran | Whether a test would notice those lines being wrong |
| [agentic-qe mutation skill](https://playbooks.com/skills/proffesor-for-testing/agentic-qe/mutation-testing) | Instructions for an agent to do mutation testing | A tool that does it, with the same result every run |

From each project's own description; corrections welcome. For large, long-running mutation campaigns, Stryker remains the more complete tool.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). A test reported as decorative that isn't, or a survivor no test could ever catch, is the most useful report.

MIT licensed.
