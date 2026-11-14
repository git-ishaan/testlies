import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./model.js";

export interface Project {
  runner: "vitest" | "jest";
  /** The runner's JavaScript entry point, run with this Node (no shell, works on Windows). */
  entry: string;
  /** Installed major version of the runner: flags differ between versions. */
  major: number;
  packageManager: "npm" | "pnpm" | "yarn" | "bun";
  typescript: boolean;
}

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

/** Finds the test runner from package.json and node_modules: vitest or jest, nothing to configure. */
export function detect(root: string, forced?: "vitest" | "jest"): Project {
  let pkg: PackageJson;
  try {
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as PackageJson;
  } catch {
    throw new UserError("No package.json in the repository root. testlies works on JavaScript and TypeScript projects that use vitest or jest.");
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const script = pkg.scripts?.test ?? "";
  const has = (name: string) => name in deps || new RegExp(`\\b${name}\\b`).test(script);
  const runner = forced ?? (has("vitest") ? "vitest" : has("jest") ? "jest" : undefined);
  if (!runner) throw new UserError("No vitest or jest found in package.json. testlies supports those two runners; pass --runner if yours is set up differently.");
  const entry = runner === "vitest" ? join(root, "node_modules", "vitest", "vitest.mjs") : join(root, "node_modules", "jest", "bin", "jest.js");
  if (!existsSync(entry)) throw new UserError(`${runner} isn't installed (no ${runner === "vitest" ? "node_modules/vitest" : "node_modules/jest"}). Install your dependencies first.`);
  let major = 0;
  try {
    major = Number.parseInt(JSON.parse(readFileSync(join(root, "node_modules", runner, "package.json"), "utf8")).version, 10) || 0;
  } catch {
    // Unknown version: only flags every supported version has are used.
  }
  const packageManager = existsSync(join(root, "pnpm-lock.yaml"))
    ? "pnpm"
    : existsSync(join(root, "yarn.lock"))
      ? "yarn"
      : existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb"))
        ? "bun"
        : "npm";
  return { runner, entry, major, packageManager, typescript: existsSync(join(root, "tsconfig.json")) || "typescript" in deps };
}

const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TEST = /(?:^|\/)(?:__tests__|__mocks__|tests?|spec|e2e|fixtures?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const NOT_SOURCE = /\.d\.[cm]?ts$|(?:^|\/)(?:[^/]+\.config\.[cm]?[jt]s|node_modules\/.*|dist\/.*|build\/.*|coverage\/.*)$/;

/** Source files testlies mutates: code that isn't a test, a type declaration, a config file or build output. */
export const isSource = (path: string) => CODE.test(path) && !TEST.test(path) && !NOT_SOURCE.test(path);
export const isTestFile = (path: string) => CODE.test(path) && TEST.test(path);
