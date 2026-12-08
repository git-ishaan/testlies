import { readFileSync } from "node:fs";
import { MutantCache } from "./cache.js";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { detect, isSource, type Project } from "./detect.js";
import { changedLines, listFiles, repoRoot } from "./git.js";
import { type Mutant, type MutantResult, UserError, type WeakTest } from "./model.js";
import { apply, mutantsFor, parses } from "./mutate.js";
import { isLoadError, runRelated, type TestRun } from "./runner.js";
import { createSandboxes, type Sandbox } from "./sandbox.js";
import { weakTests } from "./weak.js";

export interface EngineOptions {
  cwd: string;
  all?: boolean;
  base?: string;
  commits?: number;
  maxMutants?: number;
  workers?: number;
  runner?: "vitest" | "jest";
  /** Tests matching this pattern may fail before mutation; they're left out of the scoring. */
  allowFailing?: RegExp;
  /** Run the baseline twice and leave tests that flip out of the score (default true). */
  flakyGuard?: boolean;
  /** Folder for the mutant result cache; no caching when omitted. */
  cacheDir?: string;
  onProgress?: (done: number, total: number) => void;
}

export interface EngineResult {
  project: Project;
  root: string;
  scope: { mode: "diff" | "all"; base?: string; files: string[] };
  mutants: MutantResult[];
  generated: number;
  sampled: boolean;
  testFiles: string[];
  flaky: string[];
  weak: WeakTest[];
  durationMs: number;
}

export const DEFAULT_MAX_MUTANTS = 150;
/** A baseline this slow per file means the related set is huge; the mutant timeout still follows it. */
const BASELINE_TIMEOUT = 5 * 60_000;

export class BaselineError extends UserError {
  override name = "BaselineError";
}

export async function runEngine(opts: EngineOptions): Promise<EngineResult> {
  const started = performance.now();
  const root = repoRoot(opts.cwd);
  const project = detect(root, opts.runner);

  // Scope: changed lines of changed source files, or every source file with --all.
  let scope: EngineResult["scope"];
  let targets: Map<string, Set<number> | "all">;
  if (opts.all) {
    targets = new Map(listFiles(root).filter(isSource).map((f) => [f, "all" as const]));
    scope = { mode: "all", files: [...targets.keys()].sort() };
  } else {
    const changed = changedLines(root, { ...(opts.base !== undefined ? { base: opts.base } : {}), ...(opts.commits !== undefined ? { commits: opts.commits } : {}) });
    targets = new Map([...changed.lines].filter(([f]) => isSource(f)));
    scope = { mode: "diff", base: changed.base, files: [...targets.keys()].sort() };
  }

  const all: Mutant[] = [];
  for (const file of scope.files) {
    let code: string;
    try {
      code = readFileSync(join(root, file), "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    all.push(...(mutantsFor(file, code, targets.get(file) ?? "all") ?? []));
  }
  const max = opts.maxMutants ?? DEFAULT_MAX_MUTANTS;
  const chosen = sample(all, max);
  const result: EngineResult = { project, root, scope, mutants: [], generated: all.length, sampled: chosen.length < all.length, testFiles: [], flaky: [], weak: [], durationMs: 0 };
  if (chosen.length === 0) {
    result.durationMs = performance.now() - started;
    return result;
  }

  const files = [...new Set(chosen.map((m) => m.file))];
  const count = Math.max(1, Math.min(opts.workers ?? Math.max(1, availableParallelism() - 1), chosen.length, 8));
  const boxes = createSandboxes(root, count);
  const cleanup = () => boxes.forEach((b) => b.dispose());
  // Ctrl-C mid-run still removes the sandboxes.
  const onInterrupt = () => {
    cleanup();
    process.exit(130);
  };
  process.once("SIGINT", onInterrupt);
  try {
    // Baseline: the related tests of each file must pass before anything is mutated. With the flaky guard they
    // run twice; a test that passes once and fails once is flaky, so it's left out rather than counted as a catch.
    const baselines = new Map<string, TestRun>();
    const flaky = new Set<string>();
    await pool(files, boxes, async (file, box) => {
      const first = await runRelated(project, box.dir, file, BASELINE_TIMEOUT);
      if (opts.flakyGuard === false || first.timedOut) return void baselines.set(file, first);
      const second = await runRelated(project, box.dir, file, BASELINE_TIMEOUT);
      baselines.set(file, steady(first, second, flaky));
    });
    result.flaky = [...flaky].sort();
    const broken: string[] = [];
    for (const [file, run] of baselines) {
      const failing = [...run.tests].filter(([t, s]) => s === "failed" && !opts.allowFailing?.test(t)).map(([t]) => t);
      const errors = run.fileErrors.filter((e) => !opts.allowFailing?.test(e.file));
      if (failing.length > 0 || errors.length > 0 || run.timedOut) broken.push(...failing, ...errors.map((e) => `${e.file}: ${firstLine(e.message)}`), ...(run.timedOut ? [`tests related to ${file} took longer than ${BASELINE_TIMEOUT / 60_000} minutes`] : []));
    }
    if (broken.length > 0) {
      throw new BaselineError(`Your tests fail before mutation. Fix them first or use --allow-failing <pattern>.\n  ${[...new Set(broken)].slice(0, 10).join("\n  ")}`);
    }
    result.testFiles = [...new Set([...baselines.values()].flatMap((r) => [...r.tests.keys(), ...flaky].map((t) => t.split(" › ")[0] as string)))].sort();
    const ranTests = new Set([...baselines.values()].flatMap((r) => [...r.tests.keys()]));
    result.weak = weakTests(root, result.testFiles).filter((w) => ranTests.has(w.test));
    const cache = opts.cacheDir ? new MutantCache(opts.cacheDir, root, project, listFiles(root)) : undefined;

    const originals = new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
    let done = 0;
    const results = new Map<string, MutantResult>();
    await pool(chosen, boxes, async (m, box) => {
      const original = originals.get(m.file) as string;
      const baseline = baselines.get(m.file) as TestRun;
      const key = cache?.key(m, original, related(baseline, opts.allowFailing));
      const hit = key ? cache?.get(key) : undefined;
      const r = hit ? { ...m, ...hit, cached: true as const } : await runMutant(project, box, m, original, baseline, opts.allowFailing);
      if (key && !hit && (r.status === "caught" || r.status === "survived" || r.status === "invalid")) cache?.set(key, { status: r.status, ran: r.ran, caughtBy: r.caughtBy, durationMs: Math.round(r.durationMs) });
      results.set(m.id, r);
      opts.onProgress?.(++done, chosen.length);
    });
    result.mutants = chosen.map((m) => results.get(m.id) as MutantResult);
    cache?.save();
  } finally {
    process.off("SIGINT", onInterrupt);
    cleanup();
  }
  result.durationMs = performance.now() - started;
  return result;
}

/** Tests that passed in the baseline (both runs, with the flaky guard): the ones a mutant is checked against. */
const related = (baseline: TestRun, allowFailing?: RegExp) => [...baseline.tests.keys()].filter((t) => baseline.tests.get(t) === "passed" && !allowFailing?.test(t));

/**
 * Two baseline runs merged: a test keeps its result only when both runs agree; one that flips (or appears in only
 * one run) goes into `flaky`. A file that failed to load in only one run counts as flaky too; in both, it's broken.
 */
export function steady(a: TestRun, b: TestRun, flaky: Set<string>): TestRun {
  const tests = new Map<string, "passed" | "failed">();
  for (const t of new Set([...a.tests.keys(), ...b.tests.keys()])) {
    const x = a.tests.get(t);
    const y = b.tests.get(t);
    if (x !== undefined && x === y) tests.set(t, x);
    else flaky.add(t);
  }
  const inB = new Set(b.fileErrors.map((e) => e.file));
  const fileErrors = a.fileErrors.filter((e) => inB.has(e.file));
  for (const e of [...a.fileErrors, ...b.fileErrors]) if (!fileErrors.some((f) => f.file === e.file)) flaky.add(`${e.file} (failed to load in one of two runs)`);
  return { tests, fileErrors, timedOut: a.timedOut || b.timedOut, durationMs: Math.max(a.durationMs, b.durationMs), output: b.output };
}

async function runMutant(project: Project, box: Sandbox, m: Mutant, original: string, baseline: TestRun, allowFailing?: RegExp): Promise<MutantResult> {
  const related = [...baseline.tests.keys()].filter((t) => baseline.tests.get(t) === "passed" && !allowFailing?.test(t));
  if (related.length === 0) return { ...m, status: "no-tests", ran: [], caughtBy: [], durationMs: 0 };
  const code = apply(original, m);
  if (!parses(m.file, code)) return { ...m, status: "invalid", ran: [], caughtBy: [], durationMs: 0 };
  box.write(m.file, code);
  try {
    const run = await runRelated(project, box.dir, m.file, Math.round(2 * baseline.durationMs + 2000));
    if (run.timedOut) return { ...m, status: "timeout", ran: related, caughtBy: [], durationMs: run.durationMs };
    if (run.fileErrors.length > 0 && run.fileErrors.every((e) => isLoadError(e.message)) && ![...run.tests.values()].includes("failed")) {
      return { ...m, status: "invalid", ran: [], caughtBy: [], durationMs: run.durationMs };
    }
    // Caught by every test that passed before and doesn't now; a test file that stopped loading catches it as a whole.
    const caughtBy = related.filter((t) => run.tests.get(t) !== "passed");
    const status = caughtBy.length > 0 || run.fileErrors.length > 0 ? "caught" : "survived";
    return { ...m, status, ran: related, caughtBy, durationMs: run.durationMs };
  } finally {
    box.write(m.file, original);
  }
}

/** Runs `work` for each item on the next free sandbox; one item per sandbox at a time. */
async function pool<T>(items: T[], boxes: Sandbox[], work: (item: T, box: Sandbox) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    boxes.map(async (box) => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item, box);
    }),
  );
}

/**
 * At most `max` mutants, spread evenly over files and over each file: deterministic, so the same commit and
 * flags always pick the same set.
 */
export function sample(mutants: Mutant[], max: number): Mutant[] {
  if (mutants.length <= max) return mutants;
  const byFile = new Map<string, Mutant[]>();
  for (const m of mutants) byFile.set(m.file, [...(byFile.get(m.file) ?? []), m]);
  const files = [...byFile.keys()].sort();
  const quota = new Map(files.map((f) => [f, 0]));
  // Hand out the budget one at a time, round-robin over files that still have mutants left.
  for (let left = max; left > 0; ) {
    for (const f of files) {
      if (left === 0) break;
      if ((quota.get(f) ?? 0) < (byFile.get(f)?.length ?? 0)) {
        quota.set(f, (quota.get(f) ?? 0) + 1);
        left--;
      }
    }
  }
  const out: Mutant[] = [];
  for (const f of files) {
    const list = byFile.get(f) as Mutant[];
    const k = quota.get(f) ?? 0;
    for (let i = 0; i < k; i++) out.push(list[Math.floor((i * list.length) / k)] as Mutant);
  }
  return out;
}

const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim().slice(0, 200) ?? "";
