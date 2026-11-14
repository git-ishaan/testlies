// GitHub Action for testlies. Uses only Node built-ins, git and the GitHub REST API.
// Mutation-tests the lines a pull request changes and keeps one comment with the result up to date.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderMarkdown } from "../dist/src/index.js";

const MARKER = "<!-- testlies:summary -->";
const BIN = fileURLToPath(new URL("../dist/src/bin.js", import.meta.url));
const input = (name) => (process.env[`INPUT_${name}`] ?? "").trim();
const workspace = process.env.GITHUB_WORKSPACE ?? process.cwd();
const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : {};
const pr = event.pull_request;

const base = input("BASE") || pr?.base?.sha;
if (!base) fail("No base commit: this isn't a pull_request event. Set the `base` input (for example `base: main`).");
ensureCommit(base);

const args = ["--base", base, "--json"];
if (input("MAX_MUTANTS")) args.push("--max-mutants", input("MAX_MUTANTS"));
if (input("ALLOW_FAILING")) args.push("--allow-failing", input("ALLOW_FAILING"));
let report;
try {
  report = JSON.parse(execFileSync(process.execPath, [BIN, ...args], { cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 }));
} catch (err) {
  fail(String(err.stderr || err.message).trim());
}

const percent = report.honesty === null ? "" : String(Math.round(report.honesty * 100));
output("honesty", percent);
output("survivors", String(report.survivors.length));
output("decorative", String(report.decorative.length));
const markdown = renderMarkdown(report);
console.log(markdown);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);

if (pr && input("COMMENT") !== "false") {
  const [owner, repo] = process.env.GITHUB_REPOSITORY.split("/");
  await upsertComment(github(owner, repo), pr.number, report, markdown);
}

const min = input("MIN_HONESTY");
if (min && percent !== "" && Number(percent) < Number(min)) fail(`Test honesty ${percent}% is below min-honesty ${min}.`);

/** One comment per pull request, edited on every run. Nothing is posted for a PR that changes no source lines. */
async function upsertComment(api, number, report, markdown) {
  const run = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  const body = `${MARKER}\n${markdown}\n\n<sub>[testlies run](${run}), updated on every push.</sub>\n`;
  const comments = await paginate(api, `/issues/${number}/comments?per_page=100`);
  const mine = comments.find((c) => c.body?.includes(MARKER));
  if (mine) {
    await api(`/issues/comments/${mine.id}`, { method: "PATCH", body: { body } });
    console.log(`testlies: updated comment ${mine.id}.`);
  } else if (report.counts.total > 0) {
    await api(`/issues/${number}/comments`, { method: "POST", body: { body } });
    console.log("testlies: posted a comment.");
  }
}

/** actions/checkout fetches one commit by default; fetch the base if it's missing. */
function ensureCommit(ref) {
  try {
    execFileSync("git", ["cat-file", "-e", `${ref}^{commit}`], { cwd: workspace, stdio: "ignore" });
  } catch {
    try {
      execFileSync("git", ["fetch", "--no-tags", "--depth=1", "origin", ref], { cwd: workspace, stdio: ["ignore", "ignore", "pipe"] });
    } catch (err) {
      fail(`Couldn't fetch ${ref}: ${String(err.stderr || err.message).trim()}. Check out with \`fetch-depth: 0\`.`);
    }
  }
}

function github(owner, repo) {
  const root = `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${owner}/${repo}`;
  return async (path, { method = "GET", body } = {}) => {
    const res = await fetch(root + path, {
      method,
      headers: {
        authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const hint = res.status === 403 ? " Add `permissions: pull-requests: write` to the workflow (pull requests from forks get a read-only token)." : "";
      fail(`GitHub API ${method} ${path} failed: ${res.status} ${await res.text()}${hint}`);
    }
    return res.status === 204 ? undefined : { data: await res.json(), link: res.headers.get("link") ?? "" };
  };
}

async function paginate(api, path) {
  const items = [];
  let next = path;
  while (next) {
    const res = await api(next);
    items.push(...res.data);
    const m = /<[^>]*\/repos\/[^/]+\/[^/]+(\/[^>]+)>;\s*rel="next"/.exec(res.link);
    next = m ? m[1] : undefined;
  }
  return items;
}

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function fail(message) {
  console.error(`::error title=testlies::${message}`);
  process.exit(1);
}
