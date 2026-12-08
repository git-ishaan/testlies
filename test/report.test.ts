import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EngineResult } from "../src/engine.js";
import type { MutantResult, MutantStatus } from "../src/model.js";
import { badge, card, html, renderMarkdown, renderText } from "../src/report.js";
import { buildReport, decorative, isAgentWritten } from "../src/score.js";

let n = 0;
function mutant(status: MutantStatus, ran: string[] = [], caughtBy: string[] = [], extra: Partial<MutantResult> = {}): MutantResult {
  n++;
  return { id: `m${n}`, file: "src/price.ts", line: n, operator: "boundary", start: 0, end: 1, replacement: ">=", before: "if (qty > 10)", after: "if (qty >= 10)", status, ran, caughtBy, durationMs: 1, ...extra };
}

function result(mutants: MutantResult[]): EngineResult {
  return { project: { runner: "vitest", entry: "", major: 5, packageManager: "npm", typescript: true }, root: "/r", scope: { mode: "diff", base: "main (abc1234)", files: ["src/price.ts", "src/cart.ts"] }, mutants, generated: mutants.length, sampled: false, testFiles: [], flaky: [], weak: [], durationMs: 1234 };
}

const T1 = "test/cart.test.ts › cart calculates total";
const T2 = "test/price.test.ts › price applies discount";

describe("scoring", () => {
  it("excludes invalid and untested mutants from honesty and counts them separately (A5)", () => {
    const r = buildReport(result([mutant("caught", [T2], [T2]), mutant("survived", [T1]), mutant("timeout", [T2]), mutant("invalid"), mutant("invalid"), mutant("no-tests")]), "1.0.0");
    assert.equal(r.honesty, 0.667); // (1 caught + 1 timeout) / 3 scored
    assert.deepEqual(r.counts, { total: 6, caught: 1, survived: 1, timeout: 1, invalid: 2, noTests: 1, generated: 6, sampled: false, cached: 0 });
    assert.equal(r.survivors.length, 1);
  });

  it("reports no score when nothing could be scored", () => {
    assert.equal(buildReport(result([mutant("invalid")]), "1").honesty, null);
  });

  it("calls a test decorative after 3 mutants with no catch, ignoring timeouts", () => {
    const ms = [mutant("survived", [T1, T2]), mutant("survived", [T1, T2]), mutant("caught", [T1, T2], [T2]), mutant("timeout", [T1]), mutant("timeout", [T1])];
    assert.deepEqual(decorative(ms), [{ test: T1, related: 3, caught: 0 }]);
    assert.deepEqual(decorative(ms.slice(0, 2)), [], "2 mutants aren't enough evidence");
  });

  it("ranks the worst survivors first: the most tests passed over them", () => {
    const r = buildReport(result([mutant("survived", [T1]), mutant("survived", [T1, T2])]), "1");
    assert.deepEqual(r.survivors.map((m) => m.ran.length), [2, 1]);
  });

  it("recognizes agent trailers as likely agent-written", () => {
    for (const msg of ["Add tests\n\nCo-Authored-By: Claude <noreply@anthropic.com>", "x\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)", "x\n\nCo-authored-by: Copilot <copilot@github.com>", "x\n\nCo-authored-by: devin-ai-integration[bot] <1+devin-ai-integration[bot]@users.noreply.github.com>", "aider: add tests"]) assert.ok(isAgentWritten(msg), msg);
    assert.ok(!isAgentWritten("Add tests for the cart\n\nCo-authored-by: Sam <sam@example.com>"));
  });
});

describe("terminal output", () => {
  const report = buildReport(result([mutant("caught", [T2], [T2]), mutant("survived", [T1, T2]), mutant("survived", [T1]), mutant("survived", [T1]), mutant("invalid")]), "1.0.0");

  it("leads with the score, then decorative tests, then the worst survivors", () => {
    const text = renderText(report, { color: false, plain: true, details: false });
    assert.match(text, /^testlies: 2 changed files, 5 mutants, vitest\n\n {2}Test honesty {4}25% {3}\[#####---------------\] {3}\(1 of 4 mutants caught\)/);
    assert.match(text, /1 invalid \(didn't load\), not scored/);
    assert.match(text, /Decorative tests \(ran, passed on broken code, caught nothing\)\n {4}cart\.test\.ts › "cart calculates total" {3}related to 3 mutants, caught 0/);
    assert.match(text, /Worst survivors\n {4}src\/price\.ts:2 {3}if \(qty > 10\) {2}-> {2}if \(qty >= 10\) {3}2 tests passed/);
    assert.match(text, /Next: {2}npx testlies-cli --fix-prompt/);
  });

  it("uses block characters and color outside plain mode", () => {
    const text = renderText(report, { color: true, plain: false, details: false });
    assert.match(text, /█████░{15}/);
    assert.match(text, /\x1b\[31m/);
  });

  it("marks possibly equivalent survivors", () => {
    const r = buildReport(result([mutant("survived", [T1], [], { possiblyEquivalent: true })]), "1");
    assert.match(renderText(r, { color: false, plain: true, details: false }), /1 test passed \(possibly equivalent\)/);
  });
});

describe("card, badge, Markdown and HTML (A8)", () => {
  const report = buildReport(result([mutant("caught", [T2], [T2]), mutant("survived", [T1]), mutant("survived", [T1]), mutant("survived", [T1])]), "1.0.0");

  it("renders a share card with only the user's own numbers", () => {
    const svg = card(report);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="630"/);
    assert.match(svg, />25%</);
    assert.match(svg, />1 decorative test</);
    assert.match(svg, /aria-label="Test honesty 25%, 1 decorative test"/);
    assert.ok(!svg.includes("src/") && !svg.includes("/r"), "no paths in the card");
    assert.equal((svg.match(/<text/g) ?? []).length, (svg.match(/<\/text>/g) ?? []).length);
  });

  it("writes a shields.io endpoint badge", () => {
    assert.deepEqual(badge(report), { schemaVersion: 1, label: "test honesty", message: "25%", color: "red" });
    const color = (h: number) => badge({ ...report, honesty: h }).color;
    assert.deepEqual([color(0.95), color(0.7), color(0.5), color(0.1)], ["brightgreen", "yellow", "orange", "red"]);
    assert.equal(badge({ ...report, honesty: null }).message, "n/a");
  });

  it("renders Markdown for pull requests and escapes table cells", () => {
    const md = renderMarkdown(buildReport(result([mutant("survived", [T1], [], { before: "a || b", after: "a && `b`" })]), "1"));
    assert.match(md, /^### testlies: test honesty 0%/);
    assert.match(md, /\| `src\/price\.ts:\d+` \| `a \\\|\\\| b` \| `a && 'b'` \| 1 \|/);
  });

  it("renders a self-contained, escaped HTML report", () => {
    const page = html(buildReport(result([mutant("survived", [T1], [], { before: "a < b", after: "<script>" })]), "1"));
    assert.match(page, /^<!doctype html>/);
    assert.ok(!page.includes("<script>"));
    assert.match(page, /&lt;script&gt;/);
    assert.match(page, /<th scope=col>Original<\/th>/);
  });
});
