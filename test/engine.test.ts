import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { EngineResult } from "../src/engine.js";
import { runEngine } from "../src/engine.js";
import type { MutantResult, Report } from "../src/model.js";
import { buildReport } from "../src/score.js";
import { cleanup, fixture, type Repo, ROOT_DIR, run } from "./helpers.js";

after(cleanup);

const SEEDED_DECORATIVE = (ext: string) => [`test/cart.test.${ext} › cart calculates total`, `test/cart.test.${ext} › cart checks free shipping`];
const strip = (r: Report) => JSON.stringify({ ...r, durationMs: 0, mutants: r.mutants.map((m) => ({ ...m, durationMs: 0 })), survivors: r.survivors.map((m) => ({ ...m, durationMs: 0 })) });

for (const [name, ext] of [["vitest-shop", "ts"], ["jest-shop", "js"]] as const) {
  describe(`${name} (A1, A2, A3, A6)`, () => {
    let repo: Repo;
    let first: Report;
    let statusBefore: string;
    let modulesBefore: string[];
    before(async () => {
      repo = fixture(name);
      statusBefore = repo.git("status", "--porcelain=v1", "--untracked-files=all");
      modulesBefore = readdirSync(join(ROOT_DIR, "node_modules")).filter((n) => n.startsWith("."));
      first = buildReport(await runEngine({ cwd: repo.dir, all: true, workers: 2 }), "test");
    });

    it("runs with zero configuration and detects the runner (A1)", () => {
      assert.equal(first.runner, name.startsWith("vitest") ? "vitest" : "jest");
      assert.ok(first.counts.total > 10, `only ${first.counts.total} mutants`);
      assert.ok(first.honesty !== null && first.honesty > 0.3 && first.honesty < 0.9, `honesty ${first.honesty}`);
    });

    it("identifies exactly the seeded decorative tests (A2)", () => {
      assert.deepEqual(first.decorative.map((d) => d.test).sort(), SEEDED_DECORATIVE(ext));
      for (const d of first.decorative) assert.ok(d.related >= 3);
    });

    it("explains survivors with the original and mutated line and the tests that passed", () => {
      const s = first.survivors.find((m) => m.file === `src/cart.${ext}` && m.operator === "arithmetic") as MutantResult;
      assert.ok(s, "the + → - mutant in cartTotal survives the decorative tests");
      assert.equal(s.before, "total = total + lineTotal(item.base, item.qty);");
      assert.equal(s.after, "total = total - lineTotal(item.base, item.qty);");
      assert.deepEqual(s.ran.sort(), SEEDED_DECORATIVE(ext));
      const caught = first.mutants.find((m) => m.file === `src/price.${ext}` && m.operator === "boundary" && m.line === 3) as MutantResult;
      assert.equal(caught.status, "caught");
      assert.ok(caught.caughtBy.some((t) => t.endsWith("gives 10% off from exactly 10 items")));
    });

    it("leaves the working tree, git status and node_modules untouched (A3)", () => {
      assert.equal(repo.git("status", "--porcelain=v1", "--untracked-files=all"), statusBefore);
      assert.equal(repo.git("diff", "--stat"), "");
      assert.deepEqual(readdirSync(join(ROOT_DIR, "node_modules")).filter((n) => n.startsWith(".")), modulesBefore, "runner caches must stay in the sandbox");
    });

    it("gives identical results on a second run (A6)", async () => {
      const second = buildReport(await runEngine({ cwd: repo.dir, all: true, workers: 2 }), "test");
      assert.equal(strip(second), strip(first));
    });
  });
}

describe("diff scope", () => {
  it("mutates only lines changed since the default branch, including uncommitted and untracked files", async () => {
    const repo = fixture("vitest-shop");
    repo.git("switch", "-qc", "feature");
    repo.commit("Tweak format", { "src/format.ts": readFileSync(join(repo.dir, "src/format.ts"), "utf8").replace("const negative = cents < 0;", "const negative = cents < 0 && cents !== -0;") });
    repo.write({ "src/new.ts": "export const twice = (n: number) => n * 2;\n" });
    const result = await runEngine({ cwd: repo.dir, workers: 2 });
    assert.match(result.scope.base ?? "", /^main \([0-9a-f]{7}\)$/);
    assert.deepEqual(result.scope.files, ["src/format.ts", "src/new.ts"]);
    assert.ok(result.mutants.filter((m) => m.file === "src/format.ts").every((m) => m.line === 2));
    assert.ok(result.mutants.some((m) => m.file === "src/new.ts" && m.status === "no-tests"), "a new file without tests isn't scored");
    const r = await runEngine({ cwd: repo.dir, commits: 1, workers: 2 });
    assert.deepEqual(r.scope.files, ["src/format.ts", "src/new.ts"]);
  });

  it("reports nothing to do on a branch without source changes", async () => {
    const repo = fixture("jest-shop");
    const result = await runEngine({ cwd: repo.dir, workers: 1 });
    assert.equal(result.mutants.length, 0);
    assert.match((await run(["--plain"], repo.dir)).stdout, /No source changes to mutate since main/);
  });
});

describe("baseline", () => {
  it("stops when the tests fail before mutation, and --allow-failing leaves them out", async () => {
    const repo = fixture("vitest-shop");
    repo.commit("Break a test", { "test/format.test.ts": 'import { expect, it } from "vitest";\nimport { money } from "../src/format.js";\nit("formats money", () => {\n  expect(money(1234)).toBe("$99.99");\n});\n' });
    const failing = await run(["--all", "--workers", "2"], repo.dir);
    assert.equal(failing.code, 2);
    assert.match(failing.stderr, /Your tests fail before mutation\. Fix them first or use --allow-failing <pattern>\.\n {2}test\/format\.test\.ts › formats money/);
    const allowed = await run(["--all", "--workers", "2", "--allow-failing", "format\\.test", "--json"], repo.dir);
    assert.equal(allowed.code, 0, allowed.stderr);
    const report = JSON.parse(allowed.stdout) as Report;
    assert.ok(report.mutants.filter((m) => m.file === "src/format.ts").every((m) => m.status === "no-tests"));
  });
});

describe("reports from a real run", () => {
  let repo: Repo;
  let result: EngineResult;
  let secret = "";
  before(async () => {
    repo = fixture("vitest-shop");
    // A secret-shaped value generated at runtime: it's in .env and on a surviving line.
    secret = `sk_live_${randomBytes(12).toString("hex")}`;
    repo.write({ ".env": `API_KEY=${secret}\nNODE_ENV=test\n` });
    repo.write({ ".gitignore": "node_modules/\n.env\n" });
    repo.commit("Add key header", {
      "src/headers.ts": `export function headers(retry: boolean) {\n  return retry ? { key: "${secret}", attempt: 2 } : { key: "${secret}", attempt: 1 };\n}\n`,
      // A weak test, so mutants on the line holding the secret survive and land in the prompt.
      "test/headers.test.ts": 'import { it } from "vitest";\nimport { headers } from "../src/headers.js";\nit("builds headers", () => {\n  headers(true);\n});\n',
    });
    result = await runEngine({ cwd: repo.dir, all: true, workers: 2 });
  });

  it("--json validates against the published schema (A7)", async () => {
    const schema = JSON.parse(readFileSync(join(ROOT_DIR, "schema", "report.schema.json"), "utf8"));
    const validate = new Ajv2020({ allErrors: true, validateFormats: false }).compile(schema);
    const out = await run(["--all", "--json", "--workers", "2"], repo.dir);
    assert.ok(validate(JSON.parse(out.stdout)), JSON.stringify(validate.errors));
  });

  it("--fix-prompt lists every survivor and never includes .env values (A11)", async () => {
    const out = await run(["--all", "--fix-prompt", "--workers", "2", "--out-dir", repo.dir], repo.dir);
    assert.equal(out.code, 0, out.stderr);
    const prompt = readFileSync(join(repo.dir, "testlies-fix.md"), "utf8");
    const report = buildReport(result, "test");
    assert.ok(report.survivors.length > 0);
    for (const s of report.survivors) assert.ok(prompt.includes(`### ${s.file}`) && prompt.includes(`Line ${s.line} (${s.operator})`), `${s.file}:${s.line} missing`);
    assert.ok(!prompt.includes(secret), "the .env value leaked into the prompt");
    assert.match(prompt, /\[redacted\]/);
    assert.match(prompt, /Do not change source code\. Do not delete tests\./);
    assert.ok(prompt.includes("test"), "plain values like NODE_ENV=test aren't redacted");
  });

  it("--min-honesty exits 1 below the threshold and 0 at or above it (A9)", async () => {
    const honesty = Math.round((buildReport(result, "test").honesty ?? 0) * 100);
    const below = await run(["--all", "--workers", "2", "--min-honesty", String(honesty + 1)], repo.dir);
    assert.equal(below.code, 1);
    assert.match(below.stderr, new RegExp(`Test honesty ${honesty}% is below --min-honesty ${honesty + 1}\\.`));
    assert.equal((await run(["--all", "--workers", "2", "--min-honesty", String(honesty)], repo.dir)).code, 0);
  });
});

describe("authorship split (F11)", () => {
  it("splits honesty by whether a test file's creating commit has an agent trailer", async () => {
    const repo = fixture("vitest-shop");
    repo.commit("Add clamp tests\n\nCo-Authored-By: Claude <noreply@anthropic.com>", {
      "src/clamp.ts": "export function clamp(n: number, lo: number, hi: number) {\n  if (n < lo) return lo;\n  if (n > hi) return hi;\n  return n;\n}\n",
      "test/clamp.test.ts": 'import { expect, it } from "vitest";\nimport { clamp } from "../src/clamp.js";\nit("clamps", () => {\n  expect(clamp(5, 0, 10)).toBe(5);\n});\n',
    });
    const report = buildReport(await runEngine({ cwd: repo.dir, all: true, workers: 2 }), "test", { authorship: true });
    assert.deepEqual(report.authorship?.agentFiles, ["test/clamp.test.ts"]);
    assert.ok(report.authorship?.humanFiles.includes("test/price.test.ts"));
    assert.ok((report.authorship?.agent.total ?? 0) > 0 && (report.authorship?.human.total ?? 0) > 0);
  });
});
