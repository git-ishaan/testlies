import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanup, fixture, type Repo, tempDir } from "./helpers.js";

const ACTION = fileURLToPath(new URL("../../action/run.mjs", import.meta.url));

async function fakeGitHub() {
  const comments: { id: number; body: string }[] = [];
  const calls: string[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      calls.push(`${req.method} ${req.url}`);
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET" && /\/issues\/9\/comments/.test(req.url ?? "")) return json(200, comments);
      if (req.method === "POST" && /\/issues\/9\/comments$/.test(req.url ?? "")) {
        const c = { id: 500 + comments.length, body: JSON.parse(raw).body };
        comments.push(c);
        return json(201, c);
      }
      const edit = /\/issues\/comments\/(\d+)$/.exec(req.url ?? "");
      if (req.method === "PATCH" && edit) {
        const c = comments.find((x) => x.id === Number(edit[1]));
        if (!c) return json(404, {});
        c.body = JSON.parse(raw).body;
        return json(200, c);
      }
      json(404, { message: "not mocked" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, comments, calls, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

describe("GitHub Action (A10)", () => {
  let gh: Awaited<ReturnType<typeof fakeGitHub>>;
  let repo: Repo;
  let base = "";
  let head = "";
  before(async () => {
    gh = await fakeGitHub();
    repo = fixture("vitest-shop");
    base = repo.git("rev-parse", "HEAD");
    repo.git("switch", "-qc", "feature");
    head = repo.commit("Add bulk check", { "src/price.ts": `${readFileSync(join(repo.dir, "src/price.ts"), "utf8")}\nexport const isBulk = (qty: number) => qty >= 10 && qty < 1000;\n` });
  });
  after(async () => {
    await gh.close();
    cleanup();
  });

  function runAction(extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string; outputs: string }> {
    const dir = tempDir();
    const event = join(dir, "event.json");
    const outputs = join(dir, "outputs.txt");
    writeFileSync(event, JSON.stringify({ pull_request: { number: 9, base: { sha: base }, head: { sha: head } } }));
    writeFileSync(outputs, "");
    const env = { ...process.env, GITHUB_STEP_SUMMARY: "", GITHUB_EVENT_PATH: event, GITHUB_WORKSPACE: repo.dir, GITHUB_REPOSITORY: "owner/shop", GITHUB_API_URL: gh.url, GITHUB_SERVER_URL: "https://github.com", GITHUB_RUN_ID: "1", GITHUB_TOKEN: "test-token", GITHUB_OUTPUT: outputs, TESTLIES_CACHE: join(dir, "cache"), ...extra };
    return new Promise((resolve) => {
      execFile(process.execPath, [ACTION], { env, cwd: repo.dir }, (err, stdout, stderr) => {
        resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr, outputs: readFileSync(outputs, "utf8") });
        rmSync(dir, { recursive: true, force: true });
      });
    });
  }

  it("posts one comment, then edits it on re-runs", async () => {
    const first = await runAction();
    assert.equal(first.code, 0, first.stderr);
    assert.equal(gh.comments.length, 1);
    assert.match(gh.comments[0]?.body ?? "", /^<!-- testlies:summary -->\n### testlies: test honesty \d+%/);
    assert.match(first.outputs, /honesty=\d+\nsurvivors=\d+\ndecorative=\d+/);
    const second = await runAction();
    assert.equal(second.code, 0, second.stderr);
    assert.equal(gh.comments.length, 1, "re-runs must not add comments");
    assert.deepEqual(gh.calls.filter((c) => !c.startsWith("GET")).map((c) => c.split(" ")[0]), ["POST", "PATCH"]);
    assert.equal(repo.git("status", "--porcelain"), "", "the checkout is untouched");
  });

  it("fails the job below min-honesty", async () => {
    const r = await runAction({ INPUT_MIN_HONESTY: "101", INPUT_COMMENT: "false" });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /::error title=testlies::Test honesty \d+% is below min-honesty 101\./);
  });
});
