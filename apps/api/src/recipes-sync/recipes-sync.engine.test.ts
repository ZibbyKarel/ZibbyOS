import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { recipesStatus } from "./recipes-status";
import { type SyncOptions, syncRecipes } from "./recipes-sync";

const tmp = mkdtempSync(path.join(tmpdir(), "recipes-engine-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trim();
}

function write(repo: string, rel: string, content: string): void {
  mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  writeFileSync(path.join(repo, rel), content);
}

const read = (repo: string, rel: string) => readFileSync(path.join(repo, rel), "utf8");
const versions = (repo: string) => [
  JSON.parse(read(repo, ".claude-plugin/plugin.json")).version,
  JSON.parse(read(repo, ".claude-plugin/marketplace.json")).metadata.version,
];
const originHead = () => git(origin, "rev-parse", "main");

let n = 0;
let dir: string;
let origin: string;
let work: string;
let other: string;
let opts: SyncOptions;

beforeEach(() => {
  dir = path.join(tmp, String(n++));
  origin = path.join(dir, "origin.git");
  work = path.join(dir, "work");
  other = path.join(dir, "other");
  opts = { pendingMs: 0, check: () => ({ problems: [] }), stateFile: path.join(dir, "state.json") };
  mkdirSync(dir);
  git(dir, "init", "--bare", "-b", "main", origin);
  git(dir, "clone", origin, work);
  git(work, "checkout", "-b", "main");
  write(work, ".claude-plugin/plugin.json", '{\n  "version": "0.6.1"\n}\n');
  write(work, ".claude-plugin/marketplace.json", '{\n  "metadata": { "version": "0.6.1" }\n}\n');
  write(work, "skills/a/SKILL.md", "one\n");
  git(work, "add", "-A");
  git(work, "commit", "-m", "init");
  git(work, "push", "-u", "origin", "main");
  git(dir, "clone", origin, other);
  for (const repo of [work, other]) {
    git(repo, "config", "user.name", "t");
    git(repo, "config", "user.email", "t@t");
  }
});

const status = () => recipesStatus(work, path.join(dir, "state.json"), path.join(dir, "no.json"));

describe("recipes two-way sync", () => {
  it("commits, bumps both manifests and pushes", async () => {
    write(work, "skills/a/SKILL.md", "two\n");
    write(work, "skills/b/SKILL.md", "new\n");
    const r = await syncRecipes(work, undefined, opts);
    expect(r.status).toBe("pushed");
    expect(originHead()).toBe(git(work, "rev-parse", "HEAD"));
    expect(versions(work)).toEqual(["0.6.2", "0.6.2"]);
    expect(git(work, "status", "--porcelain")).toBe("");
    expect((await status()).state).toBe("clean");
  });

  it("does not bump for docs-only changes or when the version was already bumped", async () => {
    write(work, "README.md", "docs\n");
    expect((await syncRecipes(work, undefined, opts)).status).toBe("pushed");
    expect(versions(work)).toEqual(["0.6.1", "0.6.1"]);
    write(work, ".claude-plugin/plugin.json", '{\n  "version": "0.7.0"\n}\n');
    write(work, "skills/a/SKILL.md", "two\n");
    expect((await syncRecipes(work, undefined, opts)).status).toBe("pushed");
    expect(versions(work)[0]).toBe("0.7.0");
  });

  it("rebases onto a remote that is ahead, and versions from two machines stack", async () => {
    write(other, "skills/c/SKILL.md", "from other\n");
    expect((await syncRecipes(other, undefined, opts)).status).toBe("pushed");
    write(work, "skills/a/SKILL.md", "two\n");
    expect((await syncRecipes(work, undefined, opts)).status).toBe("pushed");
    expect(versions(work)).toEqual(["0.6.3", "0.6.3"]);
    expect(read(work, "skills/c/SKILL.md")).toBe("from other\n");
    expect(originHead()).toBe(git(work, "rev-parse", "HEAD"));
  });

  it("retries a push that loses the race without leaving a stale bump", async () => {
    write(work, "skills/a/SKILL.md", "two\n");
    let checks = 0;
    const r = await syncRecipes(work, undefined, {
      ...opts,
      check: () => {
        // The second check runs right before the push: the other machine gets in first.
        if (++checks === 2) {
          write(other, "docs/x.md", "x\n");
          git(other, "add", "-A");
          git(other, "commit", "-m", "race");
          git(other, "push", "origin", "main");
        }
        return { problems: [] };
      },
    });
    expect(r.status).toBe("pushed");
    expect(versions(work)).toEqual(["0.6.2", "0.6.2"]);
    expect(git(work, "log", "--format=%s", "--grep=bump").split("\n")).toHaveLength(1);
  });

  it("drops the bump when the push fails for another reason", async () => {
    write(origin, "hooks/pre-receive", "#!/bin/sh\necho nope >&2\nexit 1\n");
    execFileSync("chmod", ["+x", path.join(origin, "hooks/pre-receive")]);
    write(work, "skills/a/SKILL.md", "two\n");
    const r = await syncRecipes(work, undefined, opts);
    expect(r.status).toBe("failed");
    expect(versions(work)).toEqual(["0.6.1", "0.6.1"]);
    const s = await status();
    expect(s.state).toBe("error");
    expect(s.unpushed).toBe(1);
  });

  it("keeps local work on a conflict", async () => {
    write(other, "skills/a/SKILL.md", "theirs\n");
    await syncRecipes(other, undefined, opts);
    write(work, "skills/a/SKILL.md", "mine\n");
    const r = await syncRecipes(work, undefined, opts);
    expect(r.status).toBe("conflict");
    expect(read(work, "skills/a/SKILL.md")).toBe("mine\n");
    expect(git(work, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(work, "status", "--porcelain")).toBe("");
    expect((await status()).state).toBe("conflict");
  });

  it("blocks on check problems (the real check) but still fast-forwards", async () => {
    write(other, "skills/c/SKILL.md", "---\nname: c\ndescription: d\ntitle: C\n---\nbody\n");
    await syncRecipes(other, undefined, opts);
    write(work, "agents/broken.md", "---\nname: 1\n---\n");
    const r = await syncRecipes(work, undefined, { ...opts, check: undefined });
    expect(r.status).toBe("blocked");
    expect(r.problems?.join("\n")).toContain("agents/broken.md");
    expect(existsSync(path.join(work, "skills/c/SKILL.md"))).toBe(true);
    expect(git(work, "log", "origin/main..HEAD")).toBe("");
    const s = await status();
    expect(s.state).toBe("blocked");
    expect(s.uncommitted).toBe(1);
    expect(s.problems.length).toBeGreaterThan(0);
  });

  it("blocks a secret without echoing it, also in an earlier unpushed commit", async () => {
    const secret = `ghp_${"a".repeat(36)}`;
    const head = originHead();
    write(work, "skills/a/SKILL.md", `token ${secret}\n`);
    const r = await syncRecipes(work, undefined, opts);
    expect(r.status).toBe("blocked");
    expect(r.problems).toEqual(["skills/a/SKILL.md: possible secret (github-pat)"]);
    expect(JSON.stringify(r)).not.toContain(secret);
    expect(git(work, "diff", "--cached")).toBe("");

    git(work, "commit", "-am", "manual");
    write(work, "skills/a/SKILL.md", "clean\n");
    git(work, "commit", "-am", "removed");
    const again = await syncRecipes(work, undefined, opts);
    expect(again.status).toBe("blocked");
    expect(originHead()).toBe(head);
  });

  it("leaves a file that is still being edited uncommitted", async () => {
    write(work, "skills/a/SKILL.md", "half\n");
    const r = await syncRecipes(work, undefined, { ...opts, pendingMs: 60_000 });
    expect(r.status).toBe("pending");
    expect(git(work, "status", "--porcelain")).toContain("skills/a/SKILL.md");
    expect((await status()).state).toBe("pending");
    const old = new Date(Date.now() - 120_000);
    utimesSync(path.join(work, "skills/a/SKILL.md"), old, old);
    expect((await syncRecipes(work, undefined, { ...opts, pendingMs: 60_000 })).status).toBe(
      "pushed",
    );
  });

  it("never commits worktrees, .DS_Store or __pycache__", async () => {
    write(work, ".DS_Store", "x");
    write(work, "skills/a/__pycache__/x.pyc", "x");
    write(work, "worktrees/t/file", "x");
    expect((await status()).uncommitted).toBe(0);
    expect((await syncRecipes(work, undefined, opts)).status).toBe("up-to-date");
    write(work, "skills/a/SKILL.md", "two\n");
    expect((await syncRecipes(work, undefined, opts)).status).toBe("pushed");
    expect(git(work, "ls-files")).not.toMatch(/DS_Store|pycache|worktrees/);
  });

  it("reports an unfinished rebase as a conflict and touches nothing", async () => {
    mkdirSync(path.join(work, ".git", "rebase-merge"));
    write(work, "skills/a/SKILL.md", "two\n");
    expect((await syncRecipes(work, undefined, opts)).status).toBe("conflict");
    expect(git(work, "status", "--porcelain")).toContain("skills/a/SKILL.md");
  });

  it("refuses a hostile configured remote", async () => {
    const r = await syncRecipes(work, undefined, { ...opts, remote: "ext::sh -c x" });
    expect(r.status).toBe("skipped");
    expect(git(work, "config", "remote.origin.url")).toBe(origin);
  });

  it("never pushes without explicit options under an isolated root", async () => {
    const head = originHead();
    write(work, "skills/a/SKILL.md", "two\n");
    const r = await syncRecipes(work);
    expect(r).toEqual({ status: "skipped", reason: "isolated data root" });
    expect(originHead()).toBe(head);
    expect(git(work, "status", "--porcelain")).toContain("skills/a/SKILL.md");
  });
});
