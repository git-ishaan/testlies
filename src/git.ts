import { execFileSync } from "node:child_process";
import { UserError } from "./model.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args).trim();
  } catch {
    return undefined;
  }
}

export function repoRoot(cwd: string): string {
  const root = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!root) throw new UserError("Not inside a git repository. Run testlies from your project's folder: it uses git to find what you changed.");
  return root;
}

/** Every file git knows about or would add: tracked plus untracked-but-not-ignored. */
export function listFiles(root: string): string[] {
  return git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
}

/** Changed line numbers per file, or "all" for files that are new in full. */
type ChangedLines = Map<string, Set<number> | "all">;

/**
 * The commit to compare against: `--commits N` → HEAD~N; `--base ref` → merge-base with that ref;
 * otherwise the merge-base with the remote default branch (origin/HEAD), or main/master.
 */
function resolveBase(root: string, opts: { base?: string; commits?: number }): { sha: string; label: string } | undefined {
  if (!tryGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"])) return undefined;
  if (opts.commits !== undefined) {
    const sha = tryGit(root, ["rev-parse", "--verify", "--quiet", `HEAD~${opts.commits}^{commit}`]);
    if (!sha) throw new UserError(`--commits ${opts.commits}: the branch has fewer commits than that.`);
    return { sha, label: `last ${opts.commits} commit${opts.commits === 1 ? "" : "s"}` };
  }
  const candidates =
    opts.base !== undefined
      ? [opts.base]
      : [tryGit(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]), "origin/main", "origin/master", "main", "master"].filter((c): c is string => Boolean(c));
  for (const ref of candidates) {
    if (!tryGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) continue;
    const sha = tryGit(root, ["merge-base", ref, "HEAD"]);
    if (sha) return { sha, label: ref };
  }
  if (opts.base !== undefined) throw new UserError(`--base "${opts.base}" is not a commit or branch in this repository.`);
  throw new UserError("Couldn't find a base branch (tried origin/HEAD, main and master). Pass --base <branch>, --commits <n>, or --all.");
}

/** Lines changed since the base, committed or not, plus untracked files in full. */
export function changedLines(root: string, opts: { base?: string; commits?: number }): { lines: ChangedLines; base: string } {
  const base = resolveBase(root, opts);
  const lines: ChangedLines = base ? parseUnifiedDiff(git(root, ["diff", base.sha, "--unified=0", "--no-color", "--no-ext-diff"])) : new Map();
  const untracked = git(root, base ? ["ls-files", "--others", "--exclude-standard", "-z"] : ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  for (const path of untracked.split("\0").filter(Boolean)) lines.set(path, "all");
  // A branch where the base is HEAD itself (on main, nothing changed) has an empty diff.
  return { lines, base: base ? `${base.label} (${base.sha.slice(0, 7)})` : "no commits yet" };
}

/** Added line numbers from `git diff --unified=0` output. */
function parseUnifiedDiff(diff: string): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  let current: Set<number> | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      if (target === "/dev/null") {
        current = undefined;
        continue;
      }
      const path = target.startsWith("b/") ? target.slice(2) : target;
      current = out.get(path) ?? new Set<number>();
      out.set(path, current);
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let i = 0; i < count; i++) current.add(start + i);
    }
  }
  for (const [path, set] of out) if (set.size === 0) out.delete(path);
  return out;
}

/** Full commit messages that touched a file, oldest first: the first is the one that created it. */
export function messagesFor(root: string, file: string): string[] {
  const out = tryGit(root, ["log", "--follow", "--reverse", "--format=%B%x00", "--", file]) ?? "";
  return out.split("\0").map((m) => m.trim()).filter(Boolean);
}
