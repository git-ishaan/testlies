import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSource, isTestFile } from "../src/detect.js";
import { sample } from "../src/engine.js";
import type { Mutant } from "../src/model.js";
import { apply, mutantsFor, parses } from "../src/mutate.js";

const after = (code: string, path = "a.ts", lines: Set<number> | "all" = "all") => (mutantsFor(path, code, lines) ?? []).map((m) => `${m.operator}: ${m.after}`);

describe("mutators (the 8 operators)", () => {
  it("relational boundary, equality, logical and arithmetic", () => {
    assert.deepEqual(after("const a = x > 1;"), ["boundary: const a = x >= 1;"]);
    assert.deepEqual(after("const a = x <= 1;"), ["boundary: const a = x < 1;"]);
    assert.deepEqual(after("const a = x === y;"), ["equality: const a = x !== y;"]);
    assert.deepEqual(after("const a = x != y;"), ["equality: const a = x == y;"]);
    assert.deepEqual(after("const a = x && y;"), ["logical: const a = x || y;"]);
    assert.deepEqual(after("const a = x + y;"), ["arithmetic: const a = x - y;"]);
    assert.deepEqual(after("const a = x * y;"), ["arithmetic: const a = x / y;"]);
    assert.deepEqual(after("const a = x % y;"), ["arithmetic: const a = x * y;"]);
  });

  it("boolean literals, return values, conditions and call removal", () => {
    assert.deepEqual(after("let on = true;"), ["boolean: let on = false;"]);
    assert.deepEqual(after("function f() { return compute(); }"), ["return: function f() { return undefined; }"]);
    assert.deepEqual(after("if (ready) go();").sort(), ["call-removal: if (ready) ;", "conditional: if (false) go();", "conditional: if (true) go();"]);
    assert.deepEqual(after("save(data);"), ["call-removal: ;"]);
    assert.deepEqual(after("async function f() { await save(data); }"), ["call-removal: async function f() { ; }"]);
  });

  it("every mutant still parses", () => {
    const code = "export function f(a: number, b: number): number {\n  if (a > b && b !== 0) {\n    track(a);\n    return a * b + 1;\n  }\n  return a % b;\n}\n";
    for (const m of mutantsFor("a.ts", code, "all") ?? []) assert.ok(parses("a.ts", apply(code, m)), m.after);
  });
});

describe("what is never mutated", () => {
  it("skips types, imports, logging, string concatenation and equivalent arithmetic", () => {
    assert.deepEqual(after('import { a } from "./a";\ntype T = true | false;\ninterface I { on: true }\nconst n: 1 | 2 = 1;'), []);
    assert.deepEqual(after("console.log(x);\nlogger.info(x);\nlog.debug(x);\ndebug(x);"), []);
    assert.deepEqual(after('const s = "n=" + n;\nconst t = `${a}` + b;'), []);
    assert.deepEqual(after("const a = x * 1;\nconst b = x + 0;\nconst c = x / 1;\nconst d = x - 0;"), []);
  });

  it("respects testlies-ignore-next-line", () => {
    assert.deepEqual(after("// testlies-ignore-next-line\nconst a = x > 1;\nconst b = y > 1;"), ["boundary: const b = y >= 1;"]);
  });

  it("only mutates changed lines in diff scope", () => {
    assert.deepEqual(after("const a = x > 1;\nconst b = y > 1;", "a.ts", new Set([2])), ["boundary: const b = y >= 1;"]);
  });

  it("runs TypeScript expressions but not their type parts", () => {
    assert.deepEqual(after("const v = (x as number) > 1;"), ["boundary: const v = (x as number) >= 1;"]);
    assert.deepEqual(after("enum Mode { On = 1 << 0 }"), []);
  });

  it("returns undefined for a file that doesn't parse", () => {
    assert.equal(mutantsFor("a.ts", "const = ;", "all"), undefined);
  });
});

describe("possibly equivalent mutants", () => {
  it("flags boundary flips whose branch returns a compared value", () => {
    const code = "function clamp(n, lo) {\n  if (n < lo) return lo;\n  return n;\n}\nconst min = (a, b) => (a < b ? a : b);\nconst big = (n) => n > 10;\n";
    const flags = (mutantsFor("a.js", code, "all") ?? []).filter((m) => m.operator === "boundary").map((m) => [m.line, Boolean(m.possiblyEquivalent)]);
    assert.deepEqual(flags, [[2, true], [5, true], [6, false]]);
  });
});

describe("determinism and sampling", () => {
  it("produces the same mutants, in the same order, every time", () => {
    const code = "export const f = (a, b) => (a > b && b !== 0 ? a * b : a + b);\nif (on) go();\n";
    assert.deepEqual(mutantsFor("a.js", code, "all"), mutantsFor("a.js", code, "all"));
  });

  it("samples evenly across files and within each file, deterministically", () => {
    const mk = (file: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${file}#${i}`, file, line: i + 1 }) as unknown as Mutant);
    const all = [...mk("a.ts", 10), ...mk("b.ts", 2), ...mk("c.ts", 30)];
    const picked = sample(all, 12);
    assert.equal(picked.length, 12);
    const per = (f: string) => picked.filter((m) => m.file === f).length;
    assert.deepEqual([per("a.ts"), per("b.ts"), per("c.ts")], [5, 2, 5]);
    assert.deepEqual(sample(all, 12), picked);
    assert.equal(sample(all, 100).length, 42);
  });
});

describe("source and test files", () => {
  it("tells them apart", () => {
    for (const f of ["src/a.ts", "lib/b.js", "c.mjs", "src/ui/d.tsx"]) assert.ok(isSource(f), f);
    for (const f of ["src/a.test.ts", "test/a.ts", "__tests__/b.js", "src/a.spec.tsx", "x.d.ts", "vitest.config.ts", "dist/a.js", "README.md"]) assert.ok(!isSource(f), f);
    assert.ok(isTestFile("test/a.test.ts"));
  });
});
