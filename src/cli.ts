import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { defaultCacheDir } from "./cache.js";
import { BaselineError, DEFAULT_MAX_MUTANTS, runEngine } from "./engine.js";
import { UserError } from "./model.js";
import { badge, card, fixPrompt, html, renderMarkdown, renderText } from "./report.js";
import { buildReport } from "./score.js";

export const VERSION: string = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

const HELP = `testlies: how many of your tests would still pass on broken code?

Breaks small parts of your changed code on purpose (mutation testing), runs the related tests, and reports
how many breaks they caught, which tests caught nothing, and what got through.

Usage
  testlies                 changed lines since the default branch (committed or not)
  testlies --all           every source file

Scope
  --base <ref>             compare with this branch or commit instead of the default branch
  --commits <n>            only the last n commits
  --all                    every source file, not just changes
  --max-mutants <n>        budget; sampled evenly across files when over (default ${DEFAULT_MAX_MUTANTS})

Output
  --details                every survivor and decorative test
  --json                   machine-readable report (schema/report.schema.json)
  --markdown               report as Markdown, as posted on pull requests
  --plain                  no color, no block characters
  --no-color               no color (NO_COLOR is respected too)
  --html                   write testlies-report.html
  --card                   write testlies-card.svg, a shareable score card
  --badge                  write testlies-badge.json, a shields.io endpoint badge
  --fix-prompt             write testlies-fix.md, a prompt for your coding agent
  --out-dir <dir>          where those files go (default: current folder)

Checks
  --min-honesty <n>        exit 1 when test honesty is below n percent
  --allow-failing <regex>  tests matching this may fail before mutation; they're left out of the score
  --runner <vitest|jest>   skip detection
  --workers <n>            parallel copies (default: CPU cores - 1, at most 8)
  --no-flaky-guard         run the tests once before mutating instead of twice (faster; flaky tests then
                           make the run fail or count as catches)
  --no-cache               re-run every mutant instead of reusing unchanged results (cache: ~/.cache/testlies,
                           TESTLIES_CACHE to move it)
  -h, --help / -v, --version

Your working tree is never changed: mutants run in temporary copies. Exit codes: 0 done, 1 below
--min-honesty, 2 usage error or tests failing before mutation.`;

export interface CliIo {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  isTTY: boolean;
}

export async function main(argv: string[], io: CliIo): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        all: { type: "boolean", default: false },
        base: { type: "string" },
        commits: { type: "string" },
        "max-mutants": { type: "string" },
        workers: { type: "string" },
        "no-flaky-guard": { type: "boolean", default: false },
        "no-cache": { type: "boolean", default: false },
        runner: { type: "string" },
        "allow-failing": { type: "string" },
        "min-honesty": { type: "string" },
        details: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        markdown: { type: "boolean", default: false },
        plain: { type: "boolean", default: false },
        "no-color": { type: "boolean", default: false },
        html: { type: "boolean", default: false },
        card: { type: "boolean", default: false },
        badge: { type: "boolean", default: false },
        "fix-prompt": { type: "boolean", default: false },
        "out-dir": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (err) {
    return usage(io, (err as Error).message);
  }
  const v = args.values;
  if (v.help) return io.stdout(HELP), 0;
  if (v.version) return io.stdout(VERSION), 0;

  const int = (name: string, raw: string | undefined, min: number, max: number) => {
    if (raw === undefined) return undefined;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw new UserError(`--${name} takes a whole number from ${min} to ${max}.`);
    return n;
  };
  try {
    if (v.json && v.markdown) return usage(io, "Use either --json or --markdown, not both.");
    if (v.all && (v.base !== undefined || v.commits !== undefined)) return usage(io, "--all mutates every source file; it can't be combined with --base or --commits.");
    if (v.base !== undefined && v.commits !== undefined) return usage(io, "Use either --base or --commits, not both.");
    if (v.runner !== undefined && v.runner !== "vitest" && v.runner !== "jest") return usage(io, "--runner takes vitest or jest.");
    const commits = int("commits", v.commits, 1, 10_000);
    const maxMutants = int("max-mutants", v["max-mutants"], 1, 100_000);
    const workers = int("workers", v.workers, 1, 64);
    const minHonesty = int("min-honesty", v["min-honesty"], 0, 100);
    let allowFailing: RegExp | undefined;
    if (v["allow-failing"] !== undefined) {
      try {
        allowFailing = new RegExp(v["allow-failing"]);
      } catch (err) {
        return usage(io, `--allow-failing isn't a valid regular expression: ${(err as Error).message}`);
      }
    }

    const progress = io.isTTY && !v.json && !v.markdown;
    const result = await runEngine({
      cwd: io.cwd,
      all: v.all,
      ...(v.base !== undefined ? { base: v.base } : {}),
      ...(commits !== undefined ? { commits } : {}),
      ...(maxMutants !== undefined ? { maxMutants } : {}),
      ...(workers !== undefined ? { workers } : {}),
      ...(v.runner ? { runner: v.runner as "vitest" | "jest" } : {}),
      ...(allowFailing ? { allowFailing } : {}),
      flakyGuard: !v["no-flaky-guard"],
      ...(v["no-cache"] ? {} : { cacheDir: defaultCacheDir(io.env) }),
      ...(progress ? { onProgress: (done: number, total: number) => io.stderr(`\x1b[2K\rtestlies: ${done}/${total} mutants`) } : {}),
    });
    if (progress && result.mutants.length > 0) io.stderr("\x1b[2K\r\x1b[1A");
    const report = buildReport(result, VERSION, { authorship: true });

    const outDir = v["out-dir"] ?? io.cwd;
    const written: string[] = [];
    const save = (name: string, content: string) => {
      const path = join(outDir, name);
      writeFileSync(path, content);
      written.push(path);
    };
    if (v.html) save("testlies-report.html", html(report));
    if (v.card) save("testlies-card.svg", card(report));
    if (v.badge) save("testlies-badge.json", `${JSON.stringify(badge(report), null, 2)}\n`);
    if (v["fix-prompt"]) save("testlies-fix.md", fixPrompt(report, result.root));

    if (v.json) io.stdout(JSON.stringify(report, null, 2));
    else if (v.markdown) io.stdout(renderMarkdown(report));
    else io.stdout(renderText(report, { color: io.isTTY && !v["no-color"] && !v.plain && !("NO_COLOR" in io.env), plain: v.plain, details: v.details }));
    if (!v.json && !v.markdown) for (const w of written) io.stdout(`Wrote ${w}`);

    // Compared as the whole percentage the report shows, so "59%" passes --min-honesty 59.
    const shown = report.honesty === null ? null : Math.round(report.honesty * 100);
    if (minHonesty !== undefined && shown !== null && shown < minHonesty) {
      if (!v.json) io.stderr(`Test honesty ${shown}% is below --min-honesty ${minHonesty}.`);
      return 1;
    }
    return 0;
  } catch (err) {
    if (err instanceof BaselineError || err instanceof UserError) {
      io.stderr(err.message);
      return 2;
    }
    throw err;
  }
}

function usage(io: CliIo, message: string): number {
  io.stderr(`${message}\nRun testlies --help for usage.`);
  return 2;
}
