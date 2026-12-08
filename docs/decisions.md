# Decisions

One line each: decision — reason — date.

- Require Node 22.18+, not the PRD's 20+ — `@babel/parser` 8 needs it, and Node 20 is end-of-life; same as the other projects — 2026-11-14
- Apply mutants by splicing the original text at the node's range instead of using magic-string — each mutant is one replacement, so a slice does it with no dependency — 2026-11-14
- Mutants run in temporary copies, never a git worktree — a worktree adds `.git/worktrees` metadata and misses uncommitted work; a copy of tracked + untracked files includes it and leaves git untouched (A3) — 2026-11-14
- The copy's node_modules is a real folder with one link per installed package (junctions on Windows), never a link to the whole folder — vitest writes caches into node_modules/.vite and .vitest-cache; this keeps them in the copy instead of the user's project — 2026-11-14
- Ignored build output (dist/, generated code) is copied too, minus node_modules, .git, caches and .env files; `git ls-files --directory` keeps node_modules from being listed file by file — Phase 0: dedent's tests load ./dist; without it a built project would look like it had failing tests — 2026-11-14
- Pass `--fsModuleCachePath` only to vitest 5+ — Phase 0: vitest 4 rejects the unknown flag and every run on defu and ufo failed — 2026-11-14
- Run the runner's own entry file with the current Node (`node_modules/vitest/vitest.mjs`, `node_modules/jest/bin/jest.js`), one worker, JSON reporter — no shell, works on Windows, and per-test results are needed to name decorative tests — 2026-11-14
- No `--bail` when running a mutant — stopping at the first failure would hide which other tests also caught it, and decorative tests need the full picture — 2026-11-14
- A mutant is caught when a test that passed in the baseline fails, or a test file stops loading for a reason other than a syntax error — matches the PRD; a module that throws at import time is a real behavior change the tests noticed — 2026-11-14
- Invalid = the mutated code doesn't parse (checked with Babel before running) or the runner reports a syntax/transform error — the PRD's "fails to compile"; type errors aren't checked because the runners strip types — 2026-11-14
- Timeout per mutant = 2 × the file's baseline run + 2 s, killed with its whole process tree; counted as caught — the PRD's rule; a mutant that hangs the tests was noticed — 2026-11-14
- Timeouts don't count toward a test's "ran against" total for decorative tests — a hang is caught but by no test in particular, so it can't count against one — 2026-11-14
- Sampling over budget is round-robin over files, then evenly spaced within each file — deterministic (A6) without a random seed, and every changed file gets mutants — 2026-11-14
- `--min-honesty` compares the whole percentage shown ("59%" passes 59) — comparing the unrounded 58.8 made the threshold disagree with what the user sees — 2026-11-14
- "Possibly equivalent": a boundary flip where the branch returns one of the compared values (`if (n < lo) return lo`, `a < b ? a : b`); still scored, marked in the report and fix prompt; `x * 1` / `x + 0` swaps are never generated — the first are usually equivalent but not provably (NaN, -0); the second are always equivalent — 2026-11-14
- Agent authorship from the creating commit's message only (Co-Authored-By Claude/Copilot/Codex/Cursor/Devin/Gemini, bot co-authors, "Generated with Claude Code", "aider:"), reported as "likely" — the PRD's F11; a person may have rewritten the file since — 2026-11-14
- The fix prompt redacts values from `.env` files that look like secrets (8+ characters with a digit, an uppercase letter or a symbol) — plain values like `NODE_ENV=test` would otherwise blank out ordinary words in the prompt — 2026-11-14
- The share card holds only the score, counts and runner — S2: no repository names, paths or code unless the user opts in — 2026-11-14
- Phase 3 (F9 agent auto-fix, F12 Python/Rust, HTML report v2) not built — the PRD's roadmap places it after Phase 2; owner approval needed — 2026-11-14
- Flaky guard runs the baseline twice by default and merges the runs (a test keeps its result only if both agree) — a flaky pass on unmutated code would otherwise either stop the run or later count as a catch; costs one extra baseline run per mutated file, `--no-flaky-guard` skips it — 2026-12-08
- Weak assertions are found statically with the existing @babel/parser dependency, not by running tests — no extra runs; constant assertions (`expect(true).toBe(true)`) are flagged too, beyond the spec's list, because they are the most common decorative pattern — 2026-12-08
- Mutant cache is a JSON file per project (no node:sqlite, no dependency); the key covers the mutated file, the mutation, the related tests' names and files, the runner version and config/lock files, but not other imported source files, which `--no-cache` covers; the engine API caches only when given a cacheDir, so library users and the determinism tests are unaffected — 2026-12-08
- npm package is testlies-cli: npm refused "testlies" as too similar to "testling"; the command and repo stay testlies — 2026-12-08
