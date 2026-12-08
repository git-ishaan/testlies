import type { EngineResult } from "./engine.js";
import { messagesFor } from "./git.js";
import type { AuthorshipSplit, DecorativeTest, MutantResult, Report } from "./model.js";

/** A test that ran against at least this many mutants and caught none of them is "decorative". */
export const DECORATIVE_MIN = 3;

/** Commit markers coding agents leave. A match makes a test file "likely agent-written", never certainly. */
const AGENT_MARKERS = [/Co-Authored-By:\s*Claude/i, /Generated with \[?Claude Code/i, /Co-Authored-By:\s*(?:openai-)?codex/i, /Co-Authored-By:\s*(?:GitHub )?Copilot/i, /Co-authored-by:\s*.*\[bot\]@users\.noreply\.github\.com/i, /Co-Authored-By:\s*(?:Cursor|Aider|Devin|Gemini)/i, /aider:/i];

export function buildReport(result: EngineResult, version: string, opts: { authorship?: boolean } = {}): Report {
  const m = result.mutants;
  const count = (s: MutantResult["status"]) => m.filter((x) => x.status === s).length;
  const caught = count("caught");
  const timeout = count("timeout");
  const survived = count("survived");
  const scored = caught + timeout + survived;
  const survivors = m
    .filter((x) => x.status === "survived")
    .sort((a, b) => b.ran.length - a.ran.length || a.file.localeCompare(b.file) || a.line - b.line);
  const report: Report = {
    version,
    runner: result.project.runner,
    scope: result.scope,
    honesty: scored === 0 ? null : round((caught + timeout) / scored),
    counts: { total: m.length, caught, survived, timeout, invalid: count("invalid"), noTests: count("no-tests"), generated: result.generated, sampled: result.sampled, cached: m.filter((x) => x.cached).length },
    decorative: decorative(m),
    flaky: result.flaky,
    weak: result.weak,
    survivors,
    mutants: m,
    durationMs: Math.round(result.durationMs),
  };
  if (opts.authorship) report.authorship = authorship(result.root, result.testFiles, m);
  return report;
}

/**
 * Tests that ran against at least DECORATIVE_MIN mutants and caught none. Timeouts don't count toward "ran":
 * a hang is caught, but by no test in particular.
 */
export function decorative(mutants: MutantResult[]): DecorativeTest[] {
  const ran = new Map<string, number>();
  const caught = new Map<string, number>();
  for (const x of mutants) {
    if (x.status !== "caught" && x.status !== "survived") continue;
    for (const t of x.ran) ran.set(t, (ran.get(t) ?? 0) + 1);
    for (const t of x.caughtBy) caught.set(t, (caught.get(t) ?? 0) + 1);
  }
  return [...ran]
    .filter(([t, n]) => n >= DECORATIVE_MIN && !caught.get(t))
    .map(([test, related]) => ({ test, related, caught: 0 as const }))
    .sort((a, b) => b.related - a.related || a.test.localeCompare(b.test));
}

/** Honesty per author kind: a mutant counts for a group when one of the group's test files ran against it. */
function authorship(root: string, testFiles: string[], mutants: MutantResult[]): AuthorshipSplit {
  const agentFiles = testFiles.filter((f) => isAgentWritten(messagesFor(root, f)[0] ?? ""));
  const humanFiles = testFiles.filter((f) => !agentFiles.includes(f));
  const group = (files: string[]) => {
    let caught = 0;
    let total = 0;
    for (const x of mutants) {
      if (x.status !== "caught" && x.status !== "survived" && x.status !== "timeout") continue;
      const fileOf = (t: string) => t.split(" › ")[0] as string;
      if (!x.ran.some((t) => files.includes(fileOf(t)))) continue;
      total++;
      if (x.status === "timeout" || x.caughtBy.some((t) => files.includes(fileOf(t)))) caught++;
    }
    return { caught, total, honesty: total === 0 ? null : round(caught / total) };
  };
  return { agentFiles, humanFiles, agent: group(agentFiles), human: group(humanFiles) };
}

export const isAgentWritten = (message: string) => AGENT_MARKERS.some((re) => re.test(message));

const round = (x: number) => Math.round(x * 1000) / 1000;
