import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { cleanup, fixture, run, tempDir } from "./helpers.js";

after(cleanup);

describe("CLI", () => {
  it("writes the card, badge and HTML report where asked (A8)", async () => {
    const repo = fixture("jest-shop");
    const out = tempDir();
    const r = await run(["--all", "--card", "--badge", "--html", "--out-dir", out, "--workers", "2", "--plain"], repo.dir);
    assert.equal(r.code, 0, r.stderr);
    assert.match(readFileSync(join(out, "testlies-card.svg"), "utf8"), /^<svg /);
    const b = JSON.parse(readFileSync(join(out, "testlies-badge.json"), "utf8"));
    assert.deepEqual(Object.keys(b), ["schemaVersion", "label", "message", "color"]);
    assert.match(b.message, /^\d+%$/);
    assert.match(readFileSync(join(out, "testlies-report.html"), "utf8"), /<h1>Test honesty \d+%<\/h1>/);
    assert.match(r.stdout, /Wrote .*testlies-card\.svg/);
    assert.ok(!existsSync(join(repo.dir, "testlies-card.svg")), "nothing written into the project unless asked");
  });

  it("rejects bad usage with exit 2", async () => {
    const repo = fixture("vitest-shop");
    for (const args of [["--json", "--markdown"], ["--all", "--base", "main"], ["--base", "main", "--commits", "1"], ["--runner", "mocha"], ["--max-mutants", "0"], ["--min-honesty", "120"], ["--allow-failing", "("], ["--bogus"], ["stray"], ["--base", "nope"]]) {
      const r = await run(args, repo.dir);
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.stdout}`);
      assert.ok(r.stderr.length > 0, args.join(" "));
    }
  });

  it("explains missing runners and repositories", async () => {
    const outside = await run([], tempDir());
    assert.match(outside.stderr, /Not inside a git repository/);
  });

  it("prints help and version", async () => {
    const repo = fixture("vitest-shop");
    assert.match((await run(["--help"], repo.dir)).stdout, /--fix-prompt/);
    assert.match((await run(["--version"], repo.dir)).stdout.trim(), /^\d+\.\d+\.\d+$/);
  });
});
