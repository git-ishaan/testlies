import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { detect, isSource, type Project } from "./detect.js";
import { changedLines, listFiles, repoRoot } from "./git.js";
import { type Mutant, type MutantResult, UserError } from "./model.js";
import { apply, mutantsFor, parses } from "./mutate.js";
import { isLoadError, runRelated, type TestRun } from "./runner.js";
import { createSandboxes, type Sandbox } from "./sandbox.js";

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
  const result: EngineResult = { project, root, scope, mutants: [], generated: all.length, sampled: chosen.length < all.length, testFiles: [], durationMs: 0 };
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
    // Baseline: the related tests of each file must pass before anything is mutated.
    const baselines = new Map<string, TestRun>();
    await pool(files, boxes, async (file, box) => {
      const run = await runRelated(project, box.dir, file, BASELINE_TIMEOUT);
      baselines.set(file, run);
    });
    const broken: string[] = [];
    for (const [file, run] of baselines) {
      const failing = [...run.tests].filter(([t, s]) => s === "failed" && !opts.allowFailing?.test(t)).map(([t]) => t);
      const errors = run.fileErrors.filter((e) => !opts.allowFailing?.test(e.file));
      if (failing.length > 0 || errors.length > 0 || run.timedOut) broken.push(...failing, ...errors.map((e) => `${e.file}: ${firstLine(e.message)}`), ...(run.timedOut ? [`tests related to ${file} took longer than ${BASELINE_TIMEOUT / 60_000} minutes`] : []));
    }
    if (broken.length > 0) {
      throw new BaselineError(`Your tests fail before mutation. Fix them first or use --allow-failing <pattern>.\n  ${[...new Set(broken)].slice(0, 10).join("\n  ")}`);
    }
    result.testFiles = [...new Set([...baselines.values()].flatMap((r) => [...r.tests.keys()].map((t) => t.split(" › ")[0] as string)))].sort();

    const originals = new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
    let done = 0;
    const results = new Map<string, MutantResult>();
    await pool(chosen, boxes, async (m, box) => {
      results.set(m.id, await runMutant(project, box, m, originals.get(m.file) as string, baselines.get(m.file) as TestRun, opts.allowFailing));
      opts.onProgress?.(++done, chosen.length);
    });
    result.mutants = chosen.map((m) => results.get(m.id) as MutantResult);
  } finally {
    process.off("SIGINT", onInterrupt);
    cleanup();
  }
  result.durationMs = performance.now() - started;
  return result;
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
