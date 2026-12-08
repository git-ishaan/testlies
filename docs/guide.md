# testlies usage guide

## 1. Install and requirements

- Node.js 22.18 or newer, git, and a project that uses vitest or jest with its dependencies installed.
- `npm install -g testlies-cli` (installs the `testlies` command), or run it once with `npx testlies-cli`. The npm package has the `-cli` suffix because npm treats `testlies` as too close to `testling`.

## 2. Quick start

On a branch with changes:

```bash
testlies                # lines changed since the default branch
testlies --all          # every source file
testlies --fix-prompt   # write testlies-fix.md for your coding agent
```

## 3. Commands and flags

| Flag | Effect | Example |
|---|---|---|
| *(none)* | Changed lines since the merge base with the default branch (origin/HEAD, main or master), committed or not, plus untracked files | `testlies` |
| `--base <ref>` | Compare with this branch or commit instead | `testlies --base develop` |
| `--commits <n>` | Only the last n commits | `testlies --commits 1` |
| `--all` | Every source file | `testlies --all` |
| `--max-mutants <n>` | Budget (default 150). Over budget, mutants are sampled evenly across files and lines, the same way every run | `testlies --all --max-mutants 400` |
| `--details` | Every survivor and decorative test, not just the worst three | `testlies --details` |
| `--json` | Machine-readable report, matching [schema/report.schema.json](../schema/report.schema.json) | `testlies --json \| jq .honesty` |
| `--markdown` | The report as Markdown, as the Action posts it | `testlies --markdown > report.md` |
| `--html` | Writes `testlies-report.html`: every mutant, keyboard-navigable tables | `testlies --all --html` |
| `--card` | Writes `testlies-card.svg`, a 1200×630 share card with your score | `testlies --card` |
| `--badge` | Writes `testlies-badge.json`, a shields.io endpoint badge | `testlies --all --badge` |
| `--fix-prompt` | Writes `testlies-fix.md`: every survivor and decorative test, with instructions for a coding agent | `testlies --fix-prompt` |
| `--out-dir <dir>` | Where those files go (default: current folder) | `--out-dir reports` |
| `--min-honesty <n>` | Exit 1 when honesty (as the whole percentage shown) is below n | `testlies --min-honesty 70` |
| `--allow-failing <regex>` | Tests matching this may fail before mutation; they're left out of the score | `--allow-failing "e2e\|flaky"` |
| `--runner <vitest\|jest>` | Skip detection | `--runner jest` |
| `--workers <n>` | Parallel copies (default: CPU cores minus one, at most 8) | `--workers 2` |
| `--no-flaky-guard` | Run the related tests once before mutating instead of twice. Faster, but a flaky test then either stops the run or counts as a catch | `--no-flaky-guard` |
| `--no-cache` | Re-run every mutant instead of reusing results from earlier runs | `--no-cache` |
| `--plain` / `--no-color` | No color or block characters / no color (`NO_COLOR` works too) | |
| `-h`, `--help` / `-v`, `--version` | | |

Exit codes: `0` done, `1` below `--min-honesty`, `2` usage error, no supported runner, or tests failing before mutation.

### Reading the result

- **Test honesty** = caught ÷ (caught + survived). Timeouts count as caught. **Invalid** mutants (the broken code no longer loads) and mutants in files **no test covers** are left out and listed separately, so they can't inflate or deflate the score.
- **Decorative test:** ran against at least 3 mutants and caught none. Timeouts don't count toward the 3, since a hang is caught but not by any test in particular.
- **Survivors** are sorted by how many tests ran and passed anyway: the more, the worse. "(likely cause: weak assertions)" means the tests that ran have weak assertions, listed under **Weak assertions**.
- **Weak assertions:** read from the test files' source, for every test related to the mutated code. A test is weak when it has no assertions, or only snapshot matches, only existence checks (`toBeDefined`, `toBeTruthy`, `.not.toBeUndefined`, `.not.toBeNull`), or only assertions on constants (`expect(true).toBe(true)`). Helpers named like checks (`assert…`, `expect…`, `verify…`, `check…`) count as assertions. Tests with computed names (`test.each`, template literals with expressions) aren't checked.
- **Flaky tests:** the related tests run twice on the unmutated code. A test that passes in one run and fails in the other is flaky: it's listed (`--details`, `flaky` in `--json`), left out of the score, and never counted as catching a mutant. A test that fails both times still stops the run, as before.
- **Cache:** each mutant's result is stored under a key made of the mutated file's content and the mutation, the names of the tests that ran and the content of their files, the runner and its version, and `package.json`, lock files and runner, TypeScript and Babel config. A re-run reuses results whose key is unchanged and says how many. A change in another source file the tests import isn't part of the key: use `--no-cache` after such a change if you want everything re-run. Timeouts are never cached. The cache is in `~/.cache/testlies` (`TESTLIES_CACHE` to move it), at most 50,000 results per project.
- **(possibly equivalent):** the mutant may behave exactly like the original, so no test could catch it. Example: `if (n < lo) return lo` versus `if (n <= lo) return lo`; when `n === lo`, both return the same value. These are still scored, but you can skip them, or add `// testlies-ignore-next-line` above the line.
- **By author:** test files whose creating commit has a coding-agent trailer (`Co-Authored-By: Claude`, "Generated with Claude Code", Copilot, Codex, Devin, Aider and similar) are "likely agent-written", and honesty is shown for them and for the rest. It's a hint from commit messages, never a certainty.

### What gets mutated

| Operator | Example |
|---|---|
| boundary | `qty > 10` → `qty >= 10` |
| equality | `a === b` → `a !== b` |
| logical | `a && b` → `a \|\| b` |
| arithmetic | `a + b` → `a - b`, `a * b` → `a / b`, `a % b` → `a * b` |
| boolean | `true` → `false` |
| return | `return total` → `return undefined` |
| conditional | `if (c)` → `if (true)` and `if (false)` |
| call-removal | `save(order);` → removed |

Never mutated: type-level code (annotations, interfaces, type aliases), imports, logging calls (`console.*`, `logger.*`, `log.*`, `debug()`), string concatenation, `x * 1` / `x + 0` (they can't change behavior), and lines after `// testlies-ignore-next-line`. Source files are code files that aren't tests (`*.test.*`, `*.spec.*`, `test/`, `__tests__/`), type declarations, config files or build output.

## 4. Supported inputs and formats

- **vitest** 4 and later and **jest** 29 and later, detected from `package.json` dependencies or the `test` script. Your runner configuration is used as is.
- The project needs its dependencies installed (`node_modules` in the repository root). Monorepos with per-package `node_modules` aren't supported yet.
- **Related tests** come from the runner itself (`vitest related <file>`, `jest --findRelatedTests <file>`), which follows imports.
- **What gets copied:** tracked files, untracked files, and ignored build output (a built `dist/`, generated code), but not `node_modules` (linked per package), `.git`, caches or `.env` files.

## 5. CI and automation

**GitHub Action:** see the workflow in the README. Inputs: `min-honesty`, `max-mutants`, `allow-failing`, `comment` (default `true`), `base`, `github-token`. Outputs: `honesty`, `survivors`, `decorative`. The comment is posted once and edited on every push; a pull request that changes no source lines gets no comment.

**Other CI:**

```bash
npx testlies-cli --base origin/main --min-honesty 70 --markdown > testlies.md
```

**With a coding agent:** after it writes tests, run `testlies --fix-prompt` and give it `testlies-fix.md`. The prompt tells it to add assertions that fail for each survivor, never to change source code or delete tests, and to run testlies again.

## 6. Troubleshooting

| Message | Fix |
|---|---|
| `Your tests fail before mutation. Fix them first or use --allow-failing <pattern>.` | The listed tests fail on unchanged code. Fix them, or pass a pattern for the ones you can't fix now |
| `No vitest or jest found in package.json.` | testlies supports vitest and jest. If yours runs through a wrapper, add the runner to devDependencies or pass `--runner` |
| `vitest isn't installed (no node_modules/vitest). Install your dependencies first.` | Run `npm ci` (or your package manager's install) |
| `Couldn't find a base branch (tried origin/HEAD, main and master).` | Pass `--base <branch>`, `--commits <n>` or `--all` |
| `No source changes to mutate since main (…).` | Nothing to test on this branch; use `--all` for the whole project |
| Many mutants "in files no test covers" | No test imports those files. Add tests, or expect them to be left out of the score |
| Many timeouts | Tests related to that file are slow or the mutant creates an infinite loop; both count as caught |

## 7. FAQ

**Why only changed lines by default?** A pull request is the moment to ask "do the new tests check the new code?", and a few dozen mutants finish in seconds.

**Is a high score proof the tests are good?** No. It means the tests catch these 8 kinds of small breaks. It's much harder to fake than coverage, but it isn't a proof.

**Will it change my files?** Never. All work happens in temporary copies. Output files are only written when you ask (`--card`, `--fix-prompt`, …).

**Why "testlies"?** The name is playful; the reports aren't: they say "caught" and "not caught", and the card only shows your own numbers.
