# Contributing to testlies

Thanks for helping. Small, focused pull requests are easiest to review. The most useful reports are a test marked decorative that isn't, or a survivor no test could catch: include the code and the test.

## Setup

Requires Node.js 22.18 or newer and git.

```bash
git clone https://github.com/git-ishaan/testlies.git
cd testlies
npm install                 # installs (including vitest and jest for the fixtures) and builds
npm test                    # builds, then runs the suite: real vitest and jest runs on the fixture shops
bash scripts/examples.sh    # runs every documented command
```

## Project layout

```
src/detect.ts    runner, version, package manager; which files are source and which are tests
src/git.ts       changed lines since the base, file lists, commit messages
src/mutate.ts    the 8 mutators (Babel AST → text ranges), skips, possibly-equivalent marking
src/sandbox.ts   temporary copies with per-package node_modules links
src/runner.ts    running related tests with a JSON reporter, timeouts, process-tree kills
src/engine.ts    scope → mutants → baseline → worker pool → results; deterministic sampling
src/score.ts     honesty, decorative tests, survivor ranking, authorship split
src/report.ts    terminal, Markdown, HTML, card, badge, fix prompt
src/cli.ts       flags and exit codes
action/          GitHub Action
test/fixtures/   vitest-shop and jest-shop: the same code, strong and decorative tests seeded
```

## Adding a mutator

1. Add it to `OPERATORS` in `src/model.ts` and to `visit()` in `src/mutate.ts`. Replace the smallest text range that makes the change.
2. Make sure every mutant it produces still parses (`test/mutate.test.ts` checks this) and that it never touches type-level code.
3. Add examples to `test/mutate.test.ts`, the table in `docs/guide.md` and the README.

## Rules

- Never change the user's working tree, git state or node_modules: everything happens in the sandbox. The engine tests check `git status` and node_modules after every run.
- Never delete or rewrite tests.
- Neutral wording in reports ("caught", "not caught").
- New dependencies need a reason in the pull request description.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages (`feat: add an optional-chaining mutator`).
