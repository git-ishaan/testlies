import assert from "node:assert/strict";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { runEngine, steady } from "../src/engine.js";
import type { TestRun } from "../src/runner.js";
import { buildReport } from "../src/score.js";
import { weakTests } from "../src/weak.js";
import { cleanup, fixture, run, tempDir } from "./helpers.js";

after(cleanup);

describe("weak-assertion detector (SF4)", () => {
  it("flags tests with no assertions, only snapshots, only existence checks or only constants", () => {
    const repo = fixture("vitest-shop");
    repo.write({
      "test/weak.test.ts": `import { describe, expect, it, test } from "vitest";
import { money } from "../src/format.js";
describe("weak", () => {
  it("snapshot only", () => { expect(money(1)).toMatchSnapshot(); });
  it("exists only", () => { expect(money(1)).toBeDefined(); expect(money(2)).not.toBeNull(); });
  it("constant only", () => { money(1); expect(true).toBe(true); });
  it("mixed weak", () => { expect(money(1)).toBeTruthy(); expect(money(1)).toMatchInlineSnapshot(); });
  it("nothing", () => { money(1); });
  it("strong", () => { expect(money(100)).toBe("$1.00"); });
  it("strong among weak", () => { expect(money(1)).toBeDefined(); expect(money(100)).toEqual("$1.00"); });
  it("negated strong", () => { expect(money(100)).not.toBe("$2.00"); });
  it("async", async () => { await expect(Promise.resolve(money(1))).resolves.toBe("$0.01"); });
  it("node assert", () => { assertEqual(money(1)); });
  it.skip("skipped", () => {});
  test(\`template \${1}\`, () => {});
  describe("nested", () => { test("deep nothing", () => { money(3); }); });
});
function assertEqual(x: string) { if (x !== "$0.01") throw new Error(x); }
`,
    });
    const weak = Object.fromEntries(weakTests(repo.dir, ["test/weak.test.ts"]).map((w) => [w.test.replace("test/weak.test.ts › ", ""), w.reason]));
    assert.deepEqual(weak, {
      "weak snapshot only": "only snapshot matches",
      "weak exists only": "only checks that a value exists (toBeDefined, toBeTruthy)",
      "weak constant only": "only asserts on constants (like expect(true).toBe(true))",
      "weak mixed weak": "only weak assertions (snapshots, existence checks or constants)",
      "weak nothing": "no assertions",
      "weak nested deep nothing": "no assertions",
    });
  });

  it("finds the fixture's decorative tests and names them as the likely cause of survivors", async () => {
    const repo = fixture("vitest-shop");
    const report = buildReport(await runEngine({ cwd: repo.dir, all: true, workers: 2 }), "test");
    assert.deepEqual(report.weak, [
      { test: "test/cart.test.ts › cart calculates total", reason: "only asserts on constants (like expect(true).toBe(true))" },
      { test: "test/cart.test.ts › cart checks free shipping", reason: "no assertions" },
    ]);
    const r = await run(["--all", "--workers", "2", "--plain"], repo.dir);
    assert.match(r.stdout, /Weak assertions/);
    assert.match(r.stdout, /src\/cart\.ts:\d+ .*\(likely cause: weak assertions\)/);
  });
});

describe("flaky-test guard (SF1)", () => {
  it("merges two baseline runs: a test that flips is flaky, a test that fails twice stays failing", () => {
    const mk = (tests: [string, "passed" | "failed"][], errors: string[] = []): TestRun => ({ tests: new Map(tests), fileErrors: errors.map((file) => ({ file, message: "x" })), timedOut: false, durationMs: 10, output: "" });
    const flaky = new Set<string>();
    const merged = steady(mk([["a", "passed"], ["b", "passed"], ["c", "failed"]], ["x.test.ts"]), mk([["a", "passed"], ["b", "failed"], ["c", "failed"]], ["x.test.ts", "y.test.ts"]), flaky);
    assert.deepEqual([...merged.tests], [["a", "passed"], ["c", "failed"]]);
    assert.deepEqual(merged.fileErrors.map((e) => e.file), ["x.test.ts"]);
    assert.deepEqual([...flaky], ["b", "y.test.ts (failed to load in one of two runs)"]);
  });

  it("leaves a test that passes once and fails once out of the score instead of stopping the run", async () => {
    const repo = fixture("vitest-shop");
    // Passes on odd runs and fails on even runs inside the same copy of the project.
    repo.commit("Add a flaky test", {
      "test/flip.test.ts": `import { existsSync, rmSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { unitPrice } from "../src/price.js";
it("flips", () => {
  if (existsSync(".flip")) { rmSync(".flip"); expect(1).toBe(2); }
  writeFileSync(".flip", "1");
  expect(unitPrice(10, 10)).toBe(9);
});
`,
    });
    const report = buildReport(await runEngine({ cwd: repo.dir, all: true, workers: 1 }), "test");
    assert.deepEqual(report.flaky, ["test/flip.test.ts › flips"]);
    assert.ok(report.mutants.every((m) => !m.ran.includes("test/flip.test.ts › flips") && !m.caughtBy.includes("test/flip.test.ts › flips")), "a flaky test never counts");
    const unguarded = await run(["--all", "--workers", "1", "--no-flaky-guard", "--json"], repo.dir);
    const u = JSON.parse(unguarded.stdout) as { flaky: string[]; mutants: { caughtBy: string[] }[] };
    assert.deepEqual(u.flaky, []);
    assert.ok(u.mutants.some((m) => m.caughtBy.includes("test/flip.test.ts › flips")), "without the guard, its random failures count as catches");
  });
});

describe("mutant cache (SF2)", () => {
  it("reuses unchanged results and re-runs only mutants whose tests changed", async () => {
    const repo = fixture("vitest-shop");
    const cacheDir = join(tempDir(), "cache");
    const runOnce = async () => buildReport(await runEngine({ cwd: repo.dir, all: true, workers: 2, cacheDir }), "test");
    const first = await runOnce();
    assert.equal(first.counts.cached, 0);
    const second = await runOnce();
    assert.equal(second.counts.cached, second.mutants.filter((m) => m.status !== "no-tests").length, "everything scored is reused");
    assert.deepEqual(second.mutants.map((m) => [m.id, m.status, m.caughtBy]), first.mutants.map((m) => [m.id, m.status, m.caughtBy]));

    // Strengthen the cart tests: cart.ts and price.ts (which cart.test.ts also reaches) re-run; format.ts doesn't.
    repo.write({ "test/cart.test.ts": `import { describe, expect, it } from "vitest";\nimport { cartTotal, isFreeShipping } from "../src/cart.js";\ndescribe("cart", () => {\n  it("calculates total", () => { expect(cartTotal([{ base: 10, qty: 2 }, { base: 5, qty: 12 }])).toBe(74); });\n  it("checks free shipping", () => { expect(isFreeShipping([{ base: 50, qty: 3 }])).toBe(true); });\n});\n` });
    const third = await runOnce();
    const byFile = (file: string) => third.mutants.filter((m) => m.file === file && m.status !== "no-tests");
    assert.ok(byFile("src/cart.ts").every((m) => !m.cached), "cart.ts mutants re-ran");
    assert.ok(byFile("src/format.ts").length > 0 && byFile("src/format.ts").every((m) => m.cached), "format.ts mutants were reused");
    assert.ok((third.honesty ?? 0) > (first.honesty ?? 1), `stronger tests raise honesty: ${first.honesty} → ${third.honesty}`);

    const fresh = await run(["--all", "--workers", "2", "--no-cache", "--json"], repo.dir, { TESTLIES_CACHE: cacheDir });
    assert.equal((JSON.parse(fresh.stdout) as { counts: { cached: number } }).counts.cached, 0, "--no-cache re-runs everything");
  });
});
