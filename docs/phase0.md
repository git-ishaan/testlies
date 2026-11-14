# Phase 0 spike: real repositories

Exit criterion from the PRD: mutate files, run the related tests, get caught/survived, and have it work on 3 sample repositories. Run on 2026-11-14, Node 26, Apple M4 Pro, `testlies --all --max-mutants 40`.

| Repository | Runner | Result | Time | `git status` after |
|---|---|---|---|---|
| unjs/defu | vitest 4.1.6, pnpm | 93% (37 of 40 caught) | 3.8 s | unchanged |
| unjs/ufo | vitest 4.1.5, pnpm | 95% (38 of 40 caught) | 15.5 s | unchanged |
| dmnd/dedent | jest 29, pnpm | 83% (19 of 23 scored caught; 17 in files no test covers) | 3.1 s | unchanged |

**What the spike found and fixed:**

- **vitest 4 rejected a vitest-5-only flag** (`--fsModuleCachePath`), so every baseline on defu and ufo failed. Flags now depend on the installed major version.
- **dedent's macro tests load `./dist/dedent.js`,** which is gitignored. In this clone `dist/` was never built, so those tests fail in the original repository too; testlies correctly reported "Your tests fail before mutation", and `--allow-failing dedent-macro` scored the rest. To keep a *built* project from looking broken, ignored build output is now copied into the sandboxes.
- **Test names came out as long `../../private/var/…` paths** because runners report real paths and macOS temporary folders are symlinks. Paths are now resolved to real paths on both sides.

**Assumptions from the PRD:**

- *`vitest related` and `jest --findRelatedTests` give acceptable test selection:* yes. Both follow imports; on the fixtures, cart tests correctly run for price mutants because cart imports price.
- *Temporary copies are cheap enough:* yes. Copying the files and linking each package takes well under a second for these repositories; most of the time is the runner starting (about 0.4 s per mutant on the fixtures).

**Speed (A4):** the test suite's 4-file, 64-mutant diff finishes in 8.2 s with 3 workers on this machine, against a 90 s limit on a 4-core CI runner.
