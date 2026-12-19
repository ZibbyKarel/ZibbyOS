import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AutomationsStorageService } from "../automations/automations.storage.service";
import { syncRecipes } from "./recipes-sync";

const tmp = mkdtempSync(path.join(tmpdir(), "recipes-sync-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    {
      cwd,
      encoding: "utf8",
    },
  ).trim();
}

function commitFile(repo: string, rel: string, content: string): void {
  mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  writeFileSync(path.join(repo, rel), content);
  git(repo, "add", "-A");
  git(repo, "commit", "-m", `edit ${rel}`);
}

let n = 0;
let work: string;
let other: string;
let dir: string;

beforeEach(() => {
  dir = path.join(tmp, String(n++));
  const origin = path.join(dir, "origin.git");
  work = path.join(dir, "work");
  other = path.join(dir, "other");
  mkdirSync(dir);
  git(dir, "init", "--bare", "-b", "main", origin);
  git(dir, "clone", origin, work);
  git(work, "checkout", "-b", "main");
  commitFile(work, "README.md", "hi");
  git(work, "push", "-u", "origin", "main");
  git(dir, "clone", origin, other);
});

function pushUpstream(rel = "zibbyos/automations/new.json", content = "{}"): void {
  commitFile(other, rel, content);
  git(other, "push", "origin", "main");
}

describe("syncRecipes", () => {
  it("is up-to-date when nothing upstream", async () => {
    const r = await syncRecipes(work);
    expect(r.status).toBe("up-to-date");
    expect(r.before).toBe(r.after);
  });

  it("fast-forwards and the stores see the new recipe on disk", async () => {
    pushUpstream(
      "zibbyos/automations/new.json",
      JSON.stringify({
        id: "new",
        name: "New",
        trigger: { type: "cron", expr: "0 9 * * *" },
        target: { type: "workflow", workflowId: "digest" },
        enabled: true,
        system: false,
      }),
    );
    const r = await syncRecipes(work);
    expect(r.status).toBe("updated");
    expect(r.before).not.toBe(r.after);
    const store = new AutomationsStorageService(
      path.join(work, "zibbyos", "automations"),
      path.join(dir, "state.json"),
    );
    expect((await store.list()).map((a) => a.id)).toContain("new");
  });

  it("untracked files do not block", async () => {
    writeFileSync(path.join(work, "scratch.txt"), "x");
    pushUpstream();
    expect((await syncRecipes(work)).status).toBe("updated");
  });

  it("skips on a dirty tracked file and leaves everything alone", async () => {
    writeFileSync(path.join(work, "README.md"), "local edit");
    pushUpstream();
    const r = await syncRecipes(work);
    expect(r.status).toBe("skipped");
    expect(r.reason).toMatch(/uncommitted/);
    expect(readFileSync(path.join(work, "README.md"), "utf8")).toBe("local edit");
    expect(() => readFileSync(path.join(work, "zibbyos/automations/new.json"))).toThrow();
  });

  it("fails on diverged history and keeps the local commit", async () => {
    commitFile(work, "local.txt", "l");
    const local = git(work, "rev-parse", "HEAD");
    pushUpstream();
    const r = await syncRecipes(work);
    expect(r.status).toBe("failed");
    expect(git(work, "rev-parse", "HEAD")).toBe(local);
  });

  it("ignores hostile pull/merge config: diverged still fails, upstream still fast-forwards", async () => {
    git(work, "config", "pull.rebase", "true");
    git(work, "config", "pull.ff", "false");
    git(work, "config", "merge.ff", "false");
    commitFile(work, "local.txt", "l");
    const local = git(work, "rev-parse", "HEAD");
    pushUpstream();
    expect((await syncRecipes(work)).status).toBe("failed");
    expect(git(work, "rev-parse", "HEAD")).toBe(local);
    git(work, "reset", "--hard", "origin/main");
    pushUpstream("more.txt", "m");
    expect((await syncRecipes(work)).status).toBe("updated");
    expect(git(work, "rev-parse", "HEAD")).toBe(git(work, "rev-parse", "origin/main"));
    expect(git(work, "rev-list", "--merges", "-n1", "HEAD")).toBe("");
  });

  it("skips on a non-main branch", async () => {
    git(work, "checkout", "-b", "feature");
    const r = await syncRecipes(work);
    expect(r.status).toBe("skipped");
    expect(r.reason).toBe("on branch feature, not main");
  });

  it("skips a folder that is not a git checkout", async () => {
    const plain = path.join(dir, "plain");
    mkdirSync(plain);
    expect((await syncRecipes(plain)).status).toBe("skipped");
  });

  it("skips a folder nested in another repo", async () => {
    const nested = path.join(work, "sub");
    mkdirSync(nested);
    const r = await syncRecipes(nested);
    expect(r.status).toBe("skipped");
    expect(r.reason).toMatch(/root of its own/);
  });

  it("works through a symlinked root", async () => {
    pushUpstream();
    const link = path.join(dir, "link");
    symlinkSync(work, link);
    expect((await syncRecipes(link)).status).toBe("updated");
  });

  it("concurrent calls share one run", async () => {
    pushUpstream();
    const [a, b] = await Promise.all([syncRecipes(work), syncRecipes(work)]);
    expect(a).toBe(b);
    expect(a.status).toBe("updated");
  });

  it("fails (never throws) when origin is unreachable", async () => {
    git(work, "remote", "set-url", "origin", path.join(dir, "missing.git"));
    const r = await syncRecipes(work);
    expect(r.status).toBe("failed");
    expect(r.reason?.length ?? 0).toBeLessThanOrEqual(400);
  });
});
