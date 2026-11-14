import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { after, describe, it } from "node:test";
import { runEngine } from "../src/engine.js";
import { cleanup, fixture } from "./helpers.js";

after(cleanup);

/** A small module with about 15 mutation sites, and a test that exercises it. */
function module(i: number) {
  const src = `export function rule${i}(a: number, b: number, on: boolean): number {
  if (a > b && on) {
    return a * b + ${i};
  }
  if (a === b || !on) {
    record(a);
    return a - b;
  }
  return a % b;
}
function record(_: number) {}
`;
  const test = `import { expect, it } from "vitest";
import { rule${i} } from "../src/rule${i}.js";
it("rule${i} multiplies when a > b", () => {
  expect(rule${i}(3, 2, true)).toBe(${6 + i});
});
it("rule${i} subtracts when equal", () => {
  expect(rule${i}(2, 2, true)).toBe(0);
});
`;
  return { [`src/rule${i}.ts`]: src, [`test/rule${i}.test.ts`]: test };
}

describe("speed (A4)", () => {
  it("finishes a 4-file, ~60-mutant diff in under 90 seconds", async () => {
    const repo = fixture("vitest-shop");
    repo.git("switch", "-qc", "rules");
    repo.commit("Add rules", { ...module(1), ...module(2), ...module(3), ...module(4) });
    const workers = Math.max(1, Math.min(availableParallelism() - 1, 3));
    const result = await runEngine({ cwd: repo.dir, workers });
    assert.equal(result.scope.files.length, 4);
    assert.ok(result.mutants.length >= 50 && result.mutants.length <= 70, `${result.mutants.length} mutants`);
    assert.ok(result.durationMs < 90_000, `took ${Math.round(result.durationMs / 1000)}s with ${workers} workers`);
    console.log(`A4: ${result.mutants.length} mutants in ${Math.round(result.durationMs / 100) / 10}s with ${workers} workers`);
  });
});
