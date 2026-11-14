import { spawn } from "node:child_process";
import { readFileSync, realpathSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import type { Project } from "./detect.js";

export interface TestRun {
  /** "test/price.test.ts › price › applies discount" → passed/failed. */
  tests: Map<string, "passed" | "failed">;
  /** Test files that failed to load or run at all, with the reason. */
  fileErrors: { file: string; message: string }[];
  timedOut: boolean;
  durationMs: number;
  /** stderr tail, for explaining a broken baseline. */
  output: string;
}

/** Messages that mean the code didn't load at all (a broken mutant), not that a test caught a behavior change. */
const LOAD_ERROR = /SyntaxError|Transform failed|Unexpected token|Failed to parse|ParseError|Expected [";,)]/;

/** Runs the tests related to `file` inside `dir`, one process, one worker, results as JSON. */
export async function runRelated(project: Project, dir: string, file: string, timeoutMs: number): Promise<TestRun> {
  const out = join(dir, `.testlies-result-${process.pid}.json`);
  rmSync(out, { force: true });
  const args =
    project.runner === "vitest"
      ? [
          project.entry, "related", file, "--run", "--reporter=json", `--outputFile=${out}`, "--maxWorkers=1", "--no-cache", "--passWithNoTests",
          // Vitest 5 added a module cache; older versions reject the flag (their cache already lives in the sandbox's node_modules/.vite).
          ...(project.major >= 5 ? [`--fsModuleCachePath=${join(dir, "node_modules", ".vitest-cache")}`] : []),
        ]
      : [project.entry, "--findRelatedTests", file, "--json", `--outputFile=${out}`, "--ci", "--runInBand", "--watchman=false", `--cacheDirectory=${join(dir, ".testlies-jest-cache")}`, "--passWithNoTests"];
  const started = performance.now();
  const { timedOut, output } = await exec(process.execPath, args, dir, timeoutMs);
  const durationMs = performance.now() - started;
  let raw: JestLikeResult | undefined;
  try {
    raw = JSON.parse(readFileSync(out, "utf8")) as JestLikeResult;
  } catch {
    raw = undefined;
  }
  const run: TestRun = { tests: new Map(), fileErrors: [], timedOut, durationMs, output: output.slice(-4000) };
  if (!raw) {
    if (!timedOut) run.fileErrors.push({ file, message: output.slice(-2000) || "the test runner produced no results" });
    return run;
  }
  // Runners report real paths; macOS temp folders are symlinks (/var → /private/var), so compare real to real.
  const realDir = realpathSync.native(dir);
  for (const suite of raw.testResults ?? []) {
    const suiteFile = relative(realDir, suite.name ?? suite.testFilePath ?? "").split("\\").join("/");
    const cases = suite.assertionResults ?? suite.testResults ?? [];
    for (const c of cases) {
      if (c.status !== "passed" && c.status !== "failed") continue;
      const name = c.fullName ?? [...(c.ancestorTitles ?? []), c.title].join(" ");
      run.tests.set(`${suiteFile} › ${name}`, c.status);
    }
    if ((suite.status === "failed" || suite.failureMessage) && !cases.some((c) => c.status === "failed")) {
      run.fileErrors.push({ file: suiteFile, message: suite.message ?? suite.failureMessage ?? "failed to run" });
    }
  }
  rmSync(out, { force: true });
  return run;
}

export const isLoadError = (message: string) => LOAD_ERROR.test(message);

interface JestLikeResult {
  testResults?: {
    name?: string;
    testFilePath?: string;
    status?: string;
    message?: string;
    failureMessage?: string | null;
    assertionResults?: JestCase[];
    testResults?: JestCase[];
  }[];
}
interface JestCase {
  fullName?: string;
  title: string;
  ancestorTitles?: string[];
  status: string;
}

/** Runs a process; on timeout kills its whole tree (runners start workers). */
function exec(cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<{ timedOut: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1", NODE_ENV: "test" }, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const keep = (d: Buffer) => {
      output = (output + d.toString()).slice(-20_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    child.on("close", () => {
      clearTimeout(timer);
      resolve({ timedOut, output });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ timedOut, output: `${output}\n${err.message}` });
    });
  });
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}
