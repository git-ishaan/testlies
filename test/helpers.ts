import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const made: string[] = [];

export function cleanup(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

export function tempDir(prefix = "testlies-test-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/**
 * A fixture project as a real git repository, with node_modules pointing at testlies' own install
 * (which has vitest and jest). Everything is committed on main.
 */
export function fixture(name: "vitest-shop" | "jest-shop"): Repo {
  const dir = tempDir();
  cpSync(join(ROOT, "test", "fixtures", name), dir, { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"), "junction");
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  const repo = new Repo(dir);
  repo.git("init", "-q", "-b", "main");
  repo.git("config", "user.email", "dev@example.com");
  repo.git("config", "user.name", "Dev");
  repo.git("config", "commit.gpgsign", "false");
  repo.commit("Initial");
  return repo;
}

export class Repo {
  constructor(readonly dir: string) {}

  git(...args: string[]): string {
    return execFileSync("git", args, { cwd: this.dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }

  write(files: Record<string, string>): void {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, path)), { recursive: true });
      writeFileSync(join(this.dir, path), text);
    }
  }

  commit(message: string, files: Record<string, string> = {}): string {
    this.write(files);
    this.git("add", "-A");
    this.git("commit", "-q", "--allow-empty", "-m", message);
    return this.git("rev-parse", "HEAD");
  }
}

export async function run(argv: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  const { main } = await import("../src/cli.js");
  let stdout = "";
  let stderr = "";
  // Each run gets its own mutant cache unless a test passes one, so runs never share results or touch ~/.cache.
  const code = await main(argv, { stdout: (s) => (stdout += `${s}\n`), stderr: (s) => (stderr += `${s}\n`), cwd, env: { TESTLIES_CACHE: tempDir("testlies-cache-"), ...env }, isTTY: false });
  return { code, stdout, stderr };
}

export const ROOT_DIR = ROOT;
