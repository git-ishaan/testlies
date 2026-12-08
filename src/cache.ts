import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Project } from "./detect.js";
import type { Mutant, MutantStatus } from "./model.js";

/** What a cached mutant run decided. Timeouts aren't cached: they depend on how busy the machine was. */
export interface CachedRun {
  status: Extract<MutantStatus, "caught" | "survived" | "invalid">;
  ran: string[];
  caughtBy: string[];
  durationMs: number;
}

/** Entries kept per project; the oldest go first. */
const MAX_ENTRIES = 50_000;

/** Files whose content changes how tests run: a change to any of them invalidates every cached result. */
const CONFIG = /^(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig(?:\.[\w-]+)?\.json|(?:vite|vitest|jest)\.config\.[cm]?[jt]s|babel\.config\.[cm]?js|\.babelrc(?:\.json)?)$/;

export function defaultCacheDir(env: NodeJS.ProcessEnv): string {
  if (env.TESTLIES_CACHE) return env.TESTLIES_CACHE;
  if (process.platform === "win32" && env.LOCALAPPDATA) return join(env.LOCALAPPDATA, "testlies");
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "testlies");
}

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

/**
 * Mutant results from earlier runs, so a re-run only tests mutants whose code or tests changed. The key covers
 * the mutated file's full content and the mutation, the names of the tests that ran and the content of their
 * files, the runner and its version, and the project's config and lock files. A change in another source file
 * the tests import isn't part of the key; --no-cache (or deleting the cache) re-runs everything.
 */
export class MutantCache {
  private readonly entries: Map<string, CachedRun>;
  private readonly path: string;
  private readonly files = new Map<string, string>();
  private readonly config: string;
  private dirty = false;

  constructor(dir: string, private readonly root: string, project: Project, rootFiles: string[]) {
    this.path = join(dir, `${sha(root).slice(0, 16)}.json`);
    let stored: Record<string, CachedRun> = {};
    try {
      stored = JSON.parse(readFileSync(this.path, "utf8")) as Record<string, CachedRun>;
    } catch {
      // No cache yet, or unreadable: start empty.
    }
    this.entries = new Map(Object.entries(stored));
    this.config = sha(JSON.stringify([project.runner, project.major, ...rootFiles.filter((f) => CONFIG.test(f)).sort().map((f) => [f, this.hashFile(f)])]));
  }

  private hashFile(file: string): string {
    let h = this.files.get(file);
    if (h === undefined) {
      h = existsSync(join(this.root, file)) ? sha(readFileSync(join(this.root, file))) : "missing";
      this.files.set(file, h);
    }
    return h;
  }

  key(m: Mutant, original: string, tests: string[]): string {
    const testFiles = [...new Set(tests.map((t) => t.split(" › ")[0] as string))].sort();
    return sha(JSON.stringify([this.config, m.file, sha(original), m.start, m.end, m.replacement, m.operator, [...tests].sort(), testFiles.map((f) => [f, this.hashFile(f)])]));
  }

  get(key: string): CachedRun | undefined {
    return this.entries.get(key);
  }

  set(key: string, run: CachedRun): void {
    this.entries.delete(key);
    this.entries.set(key, run);
    this.dirty = true;
  }

  /** Writes the cache (atomically, so an interrupted run can't leave half a file). */
  save(): void {
    if (!this.dirty) return;
    const kept = [...this.entries].slice(-MAX_ENTRIES);
    mkdirSync(join(this.path, ".."), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(kept)));
    renameSync(tmp, this.path);
  }
}
