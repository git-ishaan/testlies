import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { listFiles } from "./git.js";

/**
 * A private copy of the project where mutants are applied. The user's working tree and git state are never
 * touched: files are copied (tracked, untracked, and ignored build output, so uncommitted work and a built dist/ are included), and
 * node_modules is a real folder of links to each installed package, so runner caches (.vite, .vitest-cache)
 * are written here, not into the project.
 */
export class Sandbox {
  private constructor(readonly dir: string) {}

  static create(root: string, files: string[], label: string): Sandbox {
    const dir = mkdtempSync(join(tmpdir(), `testlies-${label}-`));
    for (const file of files) {
      const target = join(dir, file);
      mkdirSync(dirname(target), { recursive: true });
      try {
        copyFileSync(join(root, file), target);
      } catch {
        // Listed by git but deleted or unreadable in the working tree: the copy reflects the working tree.
      }
    }
    linkModules(join(root, "node_modules"), join(dir, "node_modules"));
    return new Sandbox(dir);
  }

  write(file: string, code: string): void {
    writeFileSync(join(this.dir, file), code);
  }

  /** Removes the copy. rmSync doesn't follow links, so the packages the links point to are untouched. */
  dispose(): void {
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

function linkModules(source: string, target: string): void {
  if (!existsSync(source)) return;
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    // Dot-entries are caches and metadata (.vite, .vitest-cache, .package-lock.json): the sandbox starts without them.
    if (entry.name.startsWith(".")) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    // Junctions need no special rights on Windows; elsewhere the type is ignored.
    symlinkSync(join(source, entry.name), join(target, entry.name), "junction");
  }
}

/** Ignored folders never copied: dependencies, VCS data and caches. Build output (dist/, lib/) is copied: tests often load it. */
const SKIP_IGNORED = /(?:^|\/)(?:node_modules|\.git|\.cache|\.turbo|\.next|\.nuxt|\.output|\.vite|\.parcel-cache|\.svelte-kit|coverage|\.nyc_output|\.testlies[^/]*)(?:\/|$)/;
const MAX_IGNORED_FILE = 50 * 1024 * 1024;

/**
 * Gitignored files that exist locally (a built dist/, generated code), minus dependencies, caches and .env files.
 * `--directory` makes git report ignored folders as one entry, so node_modules is never listed file by file.
 */
function ignoredFiles(root: string): string[] {
  let out = "";
  try {
    out = execFileSync("git", ["-c", "core.quotePath=false", "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return [];
  }
  const files: string[] = [];
  const keep = (f: string) => !SKIP_IGNORED.test(f) && !/(?:^|\/)\.env(?:\..+)?$/.test(f);
  const visit = (rel: string) => {
    if (!keep(rel)) return;
    let st;
    try {
      st = statSync(join(root, rel));
    } catch {
      return;
    }
    if (st.isDirectory()) for (const name of readdirSync(join(root, rel))) visit(`${rel}/${name}`);
    else if (st.isFile() && st.size <= MAX_IGNORED_FILE) files.push(rel);
  };
  for (const entry of out.split("\0").filter(Boolean)) visit(entry.replace(/\/$/, ""));
  return files;
}

/** Creates `count` sandboxes of the project. */
export function createSandboxes(root: string, count: number): Sandbox[] {
  const files = [...listFiles(root), ...ignoredFiles(root)];
  return Array.from({ length: count }, (_, i) => Sandbox.create(root, files, `w${i}`));
}
