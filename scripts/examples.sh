#!/usr/bin/env bash
# Runs the commands documented in README.md and docs/guide.md on a throwaway copy of the vitest fixture.
# CI runs this so documented behavior can't silently break.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
bin="$root/dist/src/bin.js"
testlies() { node "$bin" "$@"; }
expect_exit() {
  local want=$1
  shift
  set +e
  "$@" > /dev/null 2>&1
  local got=$?
  set -e
  if [ "$got" -ne "$want" ]; then
    echo "expected exit $want, got $got: $*" >&2
    exit 1
  fi
}
repo="$(mktemp -d)"
trap 'rm -rf "$repo" "$TESTLIES_CACHE"' EXIT
export TESTLIES_CACHE="$(mktemp -d)"

testlies --help > /dev/null
testlies --version

cp -R test/fixtures/vitest-shop/. "$repo"
ln -s "$root/node_modules" "$repo/node_modules"
cd "$repo"
printf 'node_modules/\ntestlies-*\n' > .gitignore
git init -q -b main
git config user.email ci@example.com
git config user.name ci
git add -A && git commit -qm base
git switch -qc feature
printf '\nexport const isBulk = (qty: number) => qty >= 10;\n' >> src/price.ts
git commit -qam "Add isBulk"

testlies
testlies --all --plain --details
testlies --commits 1 --json | node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); if (r.scope.files[0] !== "src/price.ts") process.exit(1)'
testlies --all --markdown > /dev/null
testlies --all --card --badge --html --fix-prompt
test -s testlies-card.svg && test -s testlies-badge.json && test -s testlies-report.html && test -s testlies-fix.md
testlies --all --max-mutants 5 --workers 1
testlies --all --workers 1 --no-cache --no-flaky-guard --json | node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); if (r.counts.cached !== 0 || r.weak.length !== 2) process.exit(1)'
testlies --all --workers 1 --json | node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); if (r.counts.cached === 0) process.exit(1)'

expect_exit 1 testlies --all --min-honesty 100
expect_exit 0 testlies --all --min-honesty 10
expect_exit 2 testlies --runner mocha
test -z "$(git status --porcelain)"
echo "examples: ok"
