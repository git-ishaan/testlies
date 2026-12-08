import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { MutantResult, Report } from "./model.js";

export interface TextOptions {
  color: boolean;
  plain: boolean;
  details: boolean;
}

const pct = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
const testName = (t: string) => t.split(" › ").slice(1).join(" › ");
const testFile = (t: string) => (t.split(" › ")[0] ?? "").split("/").at(-1) ?? "";

/** The answer first, then the three worst problems, then details on request. */
export function renderText(r: Report, opts: TextOptions): string {
  const paint = (code: string, s: string) => (opts.color ? `${code}${s}\x1b[0m` : s);
  const bold = (s: string) => paint("\x1b[1m", s);
  const dim = (s: string) => paint("\x1b[2m", s);
  const arrow = opts.plain ? "->" : "→";
  const files = r.scope.files.length;
  const scored = r.counts.caught + r.counts.timeout + r.counts.survived;
  const lines = [bold(`testlies: ${files} ${r.scope.mode === "all" ? "" : "changed "}file${files === 1 ? "" : "s"}, ${r.counts.total} mutants, ${r.runner}`), ""];

  if (r.counts.total === 0) {
    lines.push(r.scope.mode === "diff" ? `  No source changes to mutate since ${r.scope.base}. Use --all for every source file.` : "  No source files to mutate.");
    return lines.join("\n");
  }
  const color = r.honesty === null ? "" : r.honesty >= 0.8 ? "\x1b[32m" : r.honesty >= 0.6 ? "\x1b[33m" : "\x1b[31m";
  lines.push(`  ${"Test honesty".padEnd(14)} ${paint(color, bold(pct(r.honesty).padStart(4)))}   ${bar(r.honesty, opts.plain)}   (${r.counts.caught + r.counts.timeout} of ${scored} mutants caught)`);
  const notes: string[] = [];
  if (r.counts.invalid) notes.push(`${r.counts.invalid} invalid (didn't load), not scored`);
  if (r.counts.noTests) notes.push(`${r.counts.noTests} in files no test covers, not scored`);
  if (r.counts.timeout) notes.push(`${r.counts.timeout} timed out, counted as caught`);
  if (r.counts.sampled) notes.push(`sampled ${r.counts.total} of ${r.counts.generated} mutants (--max-mutants)`);
  if (r.flaky.length) notes.push(`${r.flaky.length} flaky test${r.flaky.length === 1 ? "" : "s"} (passed once, failed once) left out of the score${opts.details ? "" : " (--details)"}`);
  if (r.counts.cached) notes.push(`${r.counts.cached} of ${r.counts.total} results reused from the last run (--no-cache to re-run all)`);
  for (const n of notes) lines.push(dim(`  ${" ".repeat(14)} ${n}`));

  if (r.authorship && (r.authorship.agentFiles.length > 0 || opts.details)) {
    const a = r.authorship;
    lines.push(`  ${"By author".padEnd(14)} likely agent-written tests ${pct(a.agent.honesty)} (${a.agentFiles.length} file${a.agentFiles.length === 1 ? "" : "s"}), other tests ${pct(a.human.honesty)} (${a.humanFiles.length})`);
  }

  if (r.decorative.length > 0) {
    lines.push("", bold("  Decorative tests") + dim(" (ran, passed on broken code, caught nothing)"));
    const shown = opts.details ? r.decorative : r.decorative.slice(0, 3);
    const width = Math.min(60, Math.max(...shown.map((d) => `${testFile(d.test)} › "${testName(d.test)}"`.length)));
    for (const d of shown) lines.push(`    ${`${testFile(d.test)} › "${testName(d.test)}"`.padEnd(width)}   related to ${d.related} mutants, caught 0`);
    if (shown.length < r.decorative.length) lines.push(dim(`    and ${r.decorative.length - shown.length} more (--details)`));
  }

  if (r.weak.length > 0) {
    lines.push("", bold("  Weak assertions") + dim(" (these tests can't catch a wrong value)"));
    const shown = opts.details ? r.weak : r.weak.slice(0, 3);
    const width = Math.min(60, Math.max(...shown.map((w) => `${testFile(w.test)} › "${testName(w.test)}"`.length)));
    for (const w of shown) lines.push(`    ${`${testFile(w.test)} › "${testName(w.test)}"`.padEnd(width)}   ${w.reason}`);
    if (shown.length < r.weak.length) lines.push(dim(`    and ${r.weak.length - shown.length} more (--details)`));
  }

  if (opts.details && r.flaky.length > 0) {
    lines.push("", bold("  Flaky tests") + dim(" (passed in one baseline run, failed in the other; not scored)"));
    for (const t of r.flaky) lines.push(`    ${t}`);
  }

  if (r.survivors.length > 0) {
    lines.push("", bold(opts.details ? "  Survivors" : "  Worst survivors"));
    const shown = opts.details ? r.survivors : r.survivors.slice(0, 3);
    const where = (m: MutantResult) => `${m.file}:${m.line}`;
    const w1 = Math.max(...shown.map((m) => where(m).length));
    const w2 = Math.min(50, Math.max(...shown.map((m) => m.before.length)));
    for (const m of shown) lines.push(`    ${where(m).padEnd(w1)}   ${clip(m.before, 50).padEnd(w2)}  ${arrow}  ${clip(m.after, 50)}   ${m.ran.length} test${m.ran.length === 1 ? "" : "s"} passed${m.possiblyEquivalent ? dim(" (possibly equivalent)") : ""}${weakCause(r, m) ? dim(` (likely cause: ${weakCause(r, m)})`) : ""}`);
    if (shown.length < r.survivors.length) lines.push(dim(`    and ${r.survivors.length - shown.length} more (--details)`));
  }

  lines.push("", `  Next:  ${"npx testlies-cli --fix-prompt".padEnd(32)}${dim("prompt for your coding agent")}`, `         ${"npx testlies-cli --card".padEnd(32)}${dim("shareable score card")}`);
  return lines.join("\n");
}

function bar(x: number | null, plain: boolean): string {
  const filled = x === null ? 0 : Math.round(x * 20);
  return plain ? `[${"#".repeat(filled)}${"-".repeat(20 - filled)}]` : `${"█".repeat(filled)}${"░".repeat(20 - filled)}`;
}
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** For the GitHub Action comment and --markdown. */
export function renderMarkdown(r: Report): string {
  const scored = r.counts.caught + r.counts.timeout + r.counts.survived;
  const out = [`### testlies: test honesty ${pct(r.honesty)}`, ""];
  if (r.counts.total === 0) return [...out, "No changed source lines to mutate."].join("\n");
  out.push(`${r.counts.caught + r.counts.timeout} of ${scored} mutants caught in ${r.scope.files.length} ${r.scope.mode === "diff" ? "changed " : ""}file${r.scope.files.length === 1 ? "" : "s"} (${r.runner}).${r.counts.invalid ? ` ${r.counts.invalid} invalid mutants not scored.` : ""}${r.counts.sampled ? ` Sampled ${r.counts.total} of ${r.counts.generated}.` : ""}`, "");
  if (r.decorative.length > 0) {
    out.push("**Decorative tests** (ran, passed on broken code, caught nothing)", "", "| Test | Related mutants |", "|---|---|");
    for (const d of r.decorative.slice(0, 10)) out.push(`| \`${code(d.test)}\` | ${d.related} |`);
    out.push("");
  }
  if (r.weak.length > 0) {
    out.push("**Weak assertions** (these tests can't catch a wrong value)", "", "| Test | Why |", "|---|---|");
    for (const w of r.weak.slice(0, 10)) out.push(`| \`${code(w.test)}\` | ${w.reason} |`);
    out.push("");
  }
  if (r.flaky.length > 0) out.push(`${r.flaky.length} flaky test${r.flaky.length === 1 ? "" : "s"} (passed once, failed once before mutation) left out of the score.`, "");
  if (r.survivors.length > 0) {
    out.push("**Survivors** (every related test passed)", "", "| Where | Original | Mutated | Tests passed |", "|---|---|---|---|");
    for (const m of r.survivors.slice(0, 15)) out.push(`| \`${m.file}:${m.line}\` | \`${code(m.before)}\` | \`${code(m.after)}\` | ${m.ran.length}${weakCause(r, m) ? ` (likely cause: ${weakCause(r, m)})` : ""} |`);
    if (r.survivors.length > 15) out.push(`| … | ${r.survivors.length - 15} more | | |`);
    out.push("");
  }
  out.push("Run `npx testlies-cli --fix-prompt` locally for a prompt your coding agent can use to strengthen these tests.");
  return out.join("\n");
}
const code = (s: string) => s.replace(/`/g, "'").replace(/\|/g, "\\|");

/** "a weak test" when a test that ran against this survivor has weak assertions, so it likely explains it. */
function weakCause(r: Report, m: MutantResult): string | null {
  const weak = new Set(r.weak.map((w) => w.test));
  const n = m.ran.filter((t) => weak.has(t)).length;
  if (n === 0) return null;
  return n === m.ran.length ? "weak assertions" : `${n} of ${m.ran.length} tests have weak assertions`;
}

/** shields.io endpoint badge JSON: https://shields.io/badges/endpoint-badge */
export function badge(r: Report): { schemaVersion: 1; label: string; message: string; color: string } {
  const h = r.honesty;
  const color = h === null ? "lightgrey" : h >= 0.8 ? "brightgreen" : h >= 0.6 ? "yellow" : h >= 0.4 ? "orange" : "red";
  return { schemaVersion: 1, label: "test honesty", message: pct(h), color };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 1200×630 share card. Only the user's own numbers: no repository name, paths or code. */
export function card(r: Report): string {
  const h = r.honesty;
  const accent = h === null ? "#8b949e" : h >= 0.8 ? "#2ea043" : h >= 0.6 ? "#d29922" : "#f85149";
  const scored = r.counts.caught + r.counts.timeout + r.counts.survived;
  const width = h === null ? 0 : Math.round(h * 1000);
  const d = r.decorative.length;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="Test honesty ${pct(h)}, ${d} decorative test${d === 1 ? "" : "s"}">
  <rect width="1200" height="630" fill="#0d1117"/>
  <text x="100" y="150" fill="#8b949e" font-family="ui-sans-serif,system-ui,sans-serif" font-size="40">Test honesty</text>
  <text x="100" y="330" fill="${accent}" font-family="ui-sans-serif,system-ui,sans-serif" font-size="200" font-weight="800">${pct(h)}</text>
  <rect x="100" y="380" width="1000" height="24" rx="12" fill="#21262d"/>
  <rect x="100" y="380" width="${width}" height="24" rx="12" fill="${accent}"/>
  <text x="100" y="480" fill="#e6edf3" font-family="ui-sans-serif,system-ui,sans-serif" font-size="44" font-weight="600">${d} decorative test${d === 1 ? "" : "s"}</text>
  <text x="100" y="540" fill="#8b949e" font-family="ui-sans-serif,system-ui,sans-serif" font-size="32">${r.counts.caught + r.counts.timeout} of ${scored} mutants caught, ${esc(r.runner)}</text>
  <text x="1100" y="590" text-anchor="end" fill="#484f58" font-family="ui-monospace,monospace" font-size="24">testlies</text>
</svg>
`;
}

/** Self-contained HTML report: semantic tables, keyboard-navigable details, no scripts. */
export function html(r: Report): string {
  const rows = (list: MutantResult[]) =>
    list
      .map((m) => `<tr><td><code>${esc(m.file)}:${m.line}</code></td><td>${m.operator}</td><td><code>${esc(m.before)}</code></td><td><code>${esc(m.after)}</code></td><td>${m.status}</td><td>${m.ran.length}</td></tr>`)
      .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>testlies report</title>
<style>
:root{color-scheme:light dark;--fg:#1b1f24;--bg:#fff;--line:#d8dee4;--muted:#59636e}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--bg:#0d1117;--line:#30363d;--muted:#9da7b3}}
body{font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg);max-width:1100px;margin:0 auto;padding:24px}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid var(--line);vertical-align:top}
code{font-family:ui-monospace,monospace;font-size:13px;word-break:break-all}.muted{color:var(--muted)}summary{cursor:pointer;font-weight:600;margin:16px 0 8px}
:focus-visible{outline:3px solid #0969da;outline-offset:2px}
</style></head><body>
<h1>Test honesty ${pct(r.honesty)}</h1>
<p>${r.counts.caught + r.counts.timeout} of ${r.counts.caught + r.counts.timeout + r.counts.survived} mutants caught, ${r.counts.invalid} invalid, ${r.counts.noTests} without related tests. Runner: ${r.runner}. Scope: ${r.scope.mode === "diff" ? `changes since ${esc(r.scope.base ?? "")}` : "all source files"}.</p>
<h2>Decorative tests</h2>
${r.decorative.length === 0 ? "<p class=muted>None.</p>" : `<table><thead><tr><th scope=col>Test</th><th scope=col>Related mutants</th><th scope=col>Caught</th></tr></thead><tbody>${r.decorative.map((d) => `<tr><td><code>${esc(d.test)}</code></td><td>${d.related}</td><td>0</td></tr>`).join("")}</tbody></table>`}
<h2>Weak assertions</h2>
${r.weak.length === 0 ? "<p class=muted>None found.</p>" : `<table><thead><tr><th scope=col>Test</th><th scope=col>Why</th></tr></thead><tbody>${r.weak.map((w) => `<tr><td><code>${esc(w.test)}</code></td><td>${esc(w.reason)}</td></tr>`).join("")}</tbody></table>`}
${r.flaky.length === 0 ? "" : `<h2>Flaky tests</h2><p class=muted>Passed in one baseline run and failed in the other, so they're left out of the score.</p><ul>${r.flaky.map((t) => `<li><code>${esc(t)}</code></li>`).join("")}</ul>`}
<details open><summary>Survivors (${r.survivors.length})</summary>
<table><thead><tr><th scope=col>Where</th><th scope=col>Operator</th><th scope=col>Original</th><th scope=col>Mutated</th><th scope=col>Status</th><th scope=col>Tests ran</th></tr></thead><tbody>
${rows(r.survivors)}
</tbody></table></details>
<details><summary>All mutants (${r.mutants.length})</summary>
<table><thead><tr><th scope=col>Where</th><th scope=col>Operator</th><th scope=col>Original</th><th scope=col>Mutated</th><th scope=col>Status</th><th scope=col>Tests ran</th></tr></thead><tbody>
${rows(r.mutants)}
</tbody></table></details>
<p class=muted>testlies ${esc(r.version)}</p>
</body></html>
`;
}

/** A prompt for any coding agent: every survivor, with what to add. Values from .env files are redacted. */
export function fixPrompt(r: Report, root: string): string {
  const out = [
    "# Strengthen these tests",
    "",
    `testlies broke the code below on purpose (mutation testing) and every related test still passed. Test honesty is ${pct(r.honesty)}.`,
    "",
    "Rules:",
    "- Add assertions that fail for each mutation listed. Check the actual values the code returns or the effects it has.",
    "- Do not change source code. Do not delete tests. Do not weaken existing assertions.",
    "- When done, run `npx testlies-cli` again; every item below should be caught.",
    "",
  ];
  if (r.decorative.length > 0) {
    out.push("## Decorative tests", "", "These tests ran against broken code and caught nothing. Give each a real assertion about the result:", "");
    for (const d of r.decorative) out.push(`- \`${d.test}\` (ran against ${d.related} mutants)`);
    out.push("");
  }
  if (r.weak.length > 0) {
    out.push("## Weak assertions", "", "These tests can't catch a wrong value. Replace the assertion with one about the exact result:", "");
    for (const w of r.weak) out.push(`- \`${w.test}\`: ${w.reason}`);
    out.push("");
  }
  out.push("## Survivors", "");
  const byFile = new Map<string, MutantResult[]>();
  for (const m of r.survivors) byFile.set(m.file, [...(byFile.get(m.file) ?? []), m]);
  for (const [file, list] of byFile) {
    out.push(`### ${file}`, "");
    for (const m of list) {
      out.push(`- Line ${m.line} (${m.operator}): \`${m.before}\` → \`${m.after}\`${m.possiblyEquivalent ? " (possibly equivalent: it may behave like the original; skip it if no input can tell them apart)" : ""}`, `  Tests that ran and passed: ${m.ran.map((t) => `\`${t}\``).join(", ") || "none"}`);
    }
    out.push("");
  }
  if (r.survivors.length === 0) out.push("No survivors: every mutant was caught.", "");
  return redact(out.join("\n"), envValues(root));
}

/** Values from .env files in the repository root, so they can never end up in a prompt pasted elsewhere. */
export function envValues(root: string): string[] {
  const values: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(root).filter((f) => /^\.env(?:\..+)?$/.test(f));
  } catch {
    return values;
  }
  for (const name of names) {
    let text = "";
    try {
      text = readFileSync(join(root, name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?[A-Za-z_][\w.]*\s*=\s*(.*)$/.exec(line);
      const value = m?.[1]?.trim().replace(/^(['"])(.*)\1$/, "$2");
      // Secret-shaped values only: plain words like "test", "development" or "localhost" would blank out the prompt.
      if (value && value.length >= 8 && /[0-9A-Z]|[^\w\s]/.test(value)) values.push(value);
    }
  }
  return values.sort((a, b) => b.length - a.length);
}

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join("[redacted]");
  return out;
}
