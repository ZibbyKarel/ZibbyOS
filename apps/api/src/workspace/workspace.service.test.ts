import { passthroughBroker } from "../broker/broker.testing";
import { BrokerRefusedError, type BrokerService } from "../broker/broker.service";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gitExec from "../shared/git-exec";
import {
  WorkspaceService,
  WorkspaceSetupError,
  jiraBranchName,
  sanitizeBranchSlug,
} from "./workspace.service";

const exec = promisify(execFile);

/** Run git in `cwd` and return trimmed stdout (test helper, not the service). */
async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd });
  return stdout.trim();
}

/** A throwaway git repo with one commit, so HEAD resolves and worktrees can branch. */
async function initRepo(dir: string): Promise<void> {
  await git(dir, "init", "-b", "main");
  await git(dir, "config", "user.email", "test@zibby.local");
  await git(dir, "config", "user.name", "ZIBBY Test");
  await fs.writeFile(path.join(dir, "README.md"), "# fixture\n", "utf8");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-m", "initial");
}

/** A bare repo (acts as `origin`) with `main` as its default (HEAD) branch. */
async function initBareOrigin(dir: string): Promise<void> {
  await git(dir, "init", "--bare", "-b", "main");
}

/** Clone `origin` into `dir`, add a commit, push it — `dir` ends up with a
 * configured `origin` remote and `refs/remotes/origin/HEAD` set (as a real
 * `git clone` does), the same shape a real project checkout has. */
async function cloneAndCommit(origin: string, dir: string, message: string): Promise<string> {
  await exec("git", ["clone", origin, dir]);
  await git(dir, "config", "user.email", "test@zibby.local");
  await git(dir, "config", "user.name", "ZIBBY Test");
  await fs.writeFile(path.join(dir, `${message}.txt`), message, "utf8");
  await git(dir, "add", "-A");
  await git(dir, "commit", "-m", message);
  await git(dir, "push", "origin", "HEAD:main");
  return git(dir, "rev-parse", "HEAD");
}

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};

describe("sanitizeBranchSlug", () => {
  it.each([
    ["Delivery", "delivery"],
    ["build-feature", "build-feature"],
    ["Fix the   ___ bug!!", "fix-the-bug"],
    ["  ---trim--- ", "trim"],
    ["", "run"],
    ["!!!", "run"],
    ["UPPER_snake.Mix", "upper-snake-mix"],
  ])("normalizes %j → %j", (input, expected) => {
    expect(sanitizeBranchSlug(input)).toBe(expected);
  });

  it("caps long slugs and never leaves a trailing dash", () => {
    const slug = sanitizeBranchSlug("a".repeat(200));
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug.endsWith("-")).toBe(false);
  });
});

describe("jiraBranchName", () => {
  it("names the branch <KEY>-<title slug>, cutting the title at the URL", () => {
    expect(
      jiraBranchName(
        "Zpracuj issue CZ3TDR1-856 [Portal] Account settings page: API access credentials (OAuth) section (https://x.atlassian.net/browse/CZ3TDR1-856, projekt cms4). Workflow: Delivery.",
      ),
    ).toBe("CZ3TDR1-856-portal-account-settings-page-api-access-credentials-oauth-section");
  });
  it("is the bare key when no title follows, null without a key", () => {
    expect(jiraBranchName("Fix ABC-12")).toBe("ABC-12");
    expect(jiraBranchName("fix the login bug")).toBeNull();
    expect(jiraBranchName(undefined)).toBeNull();
  });
});

describe("WorkspaceService", () => {
  const svc = new WorkspaceService(passthroughBroker());
  let repo: string;
  let runDir: string;

  beforeEach(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), "ws-repo-"));
    runDir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-run-"));
    await initRepo(repo);
  });

  afterEach(async () => {
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(runDir, { recursive: true, force: true });
  });

  it("detects a git repo and a non-git directory", async () => {
    expect(await svc.isGitRepo(repo)).toBe(true);
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), "ws-plain-"));
    try {
      expect(await svc.isGitRepo(plain)).toBe(false);
    } finally {
      await fs.rm(plain, { recursive: true, force: true });
    }
  });

  it("creates a worktree on a zibby/* branch off HEAD without touching the main checkout", async () => {
    const headBefore = await git(repo, "rev-parse", "HEAD");
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({
      projectPath: repo,
      runId: "delivery_123",
      slug: "Delivery",
      dir,
    });

    expect(ws.branch).toBe("zibby/delivery_123-delivery");
    expect(ws.path).toBe(dir);
    expect(ws.baseRef).toBe(headBefore);
    // The worktree is checked out on the new branch.
    expect(await git(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);
    // The branch exists in the repo.
    const branches = await git(repo, "branch", "--list", ws.branch);
    expect(branches).toContain(ws.branch);

    // A commit in the worktree advances the branch but never the main checkout.
    await fs.writeFile(path.join(dir, "feature.txt"), "work\n", "utf8");
    await git(dir, "add", "-A");
    await git(dir, "commit", "-m", "feature work");
    expect(await git(repo, "rev-parse", "HEAD")).toBe(headBefore);
    expect(await git(repo, "rev-parse", ws.branch)).not.toBe(headBefore);
  });

  it("a baseBranch cuts the new branch from that branch (handover), main checkout untouched", async () => {
    const headBefore = await git(repo, "rev-parse", "HEAD");
    const first = await svc.createWorktree({
      projectPath: repo,
      runId: "r-orig",
      slug: "s",
      dir: path.join(runDir, "orig"),
    });
    await fs.writeFile(path.join(first.path, "done.txt"), "stage work\n", "utf8");
    await git(first.path, "add", "-A");
    await git(first.path, "commit", "-m", "earlier stage");
    const origTip = await git(repo, "rev-parse", first.branch);

    expect(await svc.branchExists(first.path, first.branch)).toBe(true);
    const ws = await svc.createWorktree({
      projectPath: repo,
      runId: "r-next",
      slug: "s",
      dir: path.join(runDir, "next"),
      baseBranch: first.branch,
    });
    expect(ws.branch).not.toBe(first.branch);
    expect(ws.baseRef).toBe(origTip);
    expect(await git(ws.path, "rev-parse", "HEAD")).toBe(origTip);
    expect(await git(repo, "rev-parse", "HEAD")).toBe(headBefore);
  });

  it("an unresolvable baseBranch falls back to the usual base", async () => {
    const headBefore = await git(repo, "rev-parse", "HEAD");
    expect(await svc.branchExists(repo, "zibby/gone")).toBe(false);
    const ws = await svc.createWorktree({
      projectPath: repo,
      runId: "r-fb",
      slug: "s",
      dir: path.join(runDir, "fb"),
      baseBranch: "zibby/gone",
    });
    expect(ws.baseRef).toBe(headBefore);
  });

  it("diffstat lists the worktree's commits and changed files against the base", async () => {
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({ projectPath: repo, runId: "r1", slug: "s", dir });
    await fs.writeFile(path.join(dir, "feature.txt"), "work\n", "utf8");
    await git(dir, "add", "-A");
    await git(dir, "commit", "-m", "add feature");

    const out = await svc.diffstat({ worktreePath: dir, baseRef: ws.baseRef });
    expect(out).toContain("add feature");
    expect(out).toContain("feature.txt");
  });

  it("numstat returns per-file rows (binary as 0/0) and diffStats sums them", async () => {
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({ projectPath: repo, runId: "r-ns", slug: "s", dir });
    await fs.writeFile(path.join(dir, "a.txt"), "1\n2\n3\n", "utf8");
    await fs.writeFile(path.join(dir, "b.bin"), Buffer.from([0, 1]));
    await git(dir, "add", "-A");
    await git(dir, "commit", "-m", "add files");

    const opts = { worktreePath: dir, baseRef: ws.baseRef };
    expect(await svc.numstat(opts)).toEqual([
      { path: "a.txt", additions: 3, deletions: 0 },
      { path: "b.bin", additions: 0, deletions: 0, binary: true },
    ]);
    expect(await svc.diffStats(opts)).toMatchObject({ additions: 3, deletions: 0 });
  });

  it("runChanges diffs from `from` incl. uncommitted edits; falls back to the branch; else null", async () => {
    const from = await git(repo, "rev-parse", "HEAD");
    await fs.writeFile(path.join(repo, "b.txt"), "committed-b\n", "utf8");
    await git(repo, "add", "-A");
    await git(repo, "commit", "-m", "B");
    await fs.appendFile(path.join(repo, "README.md"), "uncommitted-line\n", "utf8");

    const live = await svc.runChanges({ worktreePath: repo, from });
    expect(live?.truncated).toBe(false);
    expect(live?.diff).toContain("committed-b");
    expect(live?.diff).toContain("uncommitted-line");
    expect(live?.diff).not.toContain("+# fixture"); // initial content is context, not a change

    const branch = await git(repo, "rev-parse", "--abbrev-ref", "HEAD");
    const gone = await svc.runChanges({
      worktreePath: "/nonexistent",
      repoPath: repo,
      branch,
      from,
      baseRef: from,
    });
    expect(gone?.diff).toContain("committed-b");
    // PR-gate `from` (!== baseRef) with the worktree gone: the branch diff would be wrong.
    expect(
      await svc.runChanges({
        worktreePath: "/nonexistent",
        repoPath: repo,
        branch,
        from,
        baseRef: "other-sha",
      }),
    ).toBeNull();
    expect(gone?.diff).not.toContain("uncommitted-line");

    expect(await svc.runChanges({ worktreePath: repo, from: "not-a-rev" })).toBeNull();
    expect(await svc.runChanges({ from })).toBeNull();
  });

  it("checkpoint commits a dirty worktree, returns the sha, and never touches main", async () => {
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({ projectPath: repo, runId: "r-cp", slug: "s", dir });
    const headBefore = await git(repo, "rev-parse", "HEAD");
    await fs.writeFile(path.join(dir, "feature.txt"), "work\n", "utf8");

    const result = await svc.checkpoint({
      worktreePath: dir,
      phaseId: "koder",
      summary: "did the thing",
    });
    expect(result).not.toBeNull();
    // The branch advanced with a zibby-checkpoint commit; the main checkout did not.
    expect(await git(repo, "rev-parse", "HEAD")).toBe(headBefore);
    const log = await git(dir, "log", "--oneline", "-1");
    expect(log).toContain("zibby-checkpoint(koder): did the thing");
    expect(log).toContain(result!.sha);
    // The branch still exists; the worktree tree is now clean.
    expect(await git(repo, "branch", "--list", ws.branch)).toContain(ws.branch);
  });

  it("checkpoint returns null on a clean tree (nothing to commit)", async () => {
    const dir = path.join(runDir, "worktree");
    await svc.createWorktree({ projectPath: repo, runId: "r-clean", slug: "s", dir });
    const result = await svc.checkpoint({ worktreePath: dir, phaseId: "verify", summary: "noop" });
    expect(result).toBeNull();
  });

  it("checkpoint refuses a non-worktree directory (never the operator's main checkout)", async () => {
    // The main repo checkout has a `.git` DIR, but the guard runs git in-place only on
    // a real worktree marker; a plain non-git dir is refused outright.
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), "ws-plain-cp-"));
    try {
      await fs.writeFile(path.join(plain, "dirty.txt"), "x", "utf8");
      expect(await svc.checkpoint({ worktreePath: plain, phaseId: "x", summary: "y" })).toBeNull();
    } finally {
      await fs.rm(plain, { recursive: true, force: true });
    }
  });

  it("commitLog lists the branch commits since the base ref", async () => {
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({ projectPath: repo, runId: "r-log", slug: "s", dir });
    await fs.writeFile(path.join(dir, "a.txt"), "a\n", "utf8");
    await svc.checkpoint({ worktreePath: dir, phaseId: "koder", summary: "first" });
    const out = await svc.commitLog({ worktreePath: dir, baseRef: ws.baseRef });
    expect(out).toContain("zibby-checkpoint(koder): first");
  });

  it("removes the worktree and prunes its metadata, leaving the branch intact", async () => {
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({ projectPath: repo, runId: "r2", slug: "s", dir });
    await svc.removeWorktree({ projectPath: repo, worktreePath: dir });

    // The worktree dir is gone and git no longer lists it.
    expect(
      await fs
        .access(dir)
        .then(() => true)
        .catch(() => false),
    ).toBe(false);
    const list = await git(repo, "worktree", "list");
    expect(list).not.toContain(dir);
    // The branch is NEVER deleted — it may carry the PR.
    expect(await git(repo, "branch", "--list", ws.branch)).toContain(ws.branch);
  });

  it("prunes stale metadata even when the worktree dir was already removed (rm-first)", async () => {
    const dir = path.join(runDir, "worktree");
    await svc.createWorktree({ projectPath: repo, runId: "r3", slug: "s", dir });
    // Simulate the sandbox rm having run first: delete the dir, then prune.
    await fs.rm(dir, { recursive: true, force: true });
    await svc.removeWorktree({ projectPath: repo, worktreePath: dir });
    const list = await git(repo, "worktree", "list", "--porcelain");
    expect(list).not.toContain(dir);
  });

  it("surfaces a readable error when worktree creation fails (target dir already exists)", async () => {
    const dir = path.join(runDir, "worktree");
    // Pre-create the target with content so `git worktree add` refuses it.
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "occupied.txt"), "x", "utf8");
    await expect(
      svc.createWorktree({ projectPath: repo, runId: "r4", slug: "s", dir }),
    ).rejects.toBeInstanceOf(WorkspaceSetupError);
  });

  it("surfaces a readable error on a non-git project path", async () => {
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), "ws-plain2-"));
    try {
      await expect(
        svc.createWorktree({
          projectPath: plain,
          runId: "r5",
          slug: "s",
          dir: path.join(runDir, "worktree"),
        }),
      ).rejects.toBeInstanceOf(WorkspaceSetupError);
    } finally {
      await fs.rm(plain, { recursive: true, force: true });
    }
  });
});

/**
 * Phase 76 — `createWorktree` fetches `origin` and cuts from `origin/<default>`
 * (the origin tip), not local HEAD; degrades gracefully offline; and never
 * touches the operator's checkout (no `checkout`/`reset`). Real git plumbing
 * throughout (a bare "origin" + a second clone that pushes past it) rather than
 * mocked `execFile`, so the assertions are on observable git state — the same
 * style as the rest of this file.
 */
describe("WorkspaceService — fetch-origin base (Phase 76)", () => {
  let origin: string;
  let repo: string;
  let runDir: string;

  beforeEach(async () => {
    origin = await fs.mkdtemp(path.join(os.tmpdir(), "ws-origin-"));
    repo = await fs.mkdtemp(path.join(os.tmpdir(), "ws-clone-"));
    runDir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-run2-"));
    await initBareOrigin(origin);
  });

  afterEach(async () => {
    await fs.rm(origin, { recursive: true, force: true });
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(runDir, { recursive: true, force: true });
  });

  it("fetches origin and cuts the worktree from origin/<default>, not the (stale) local HEAD", async () => {
    const localHead = await cloneAndCommit(origin, repo, "initial");
    // A second clone pushes a NEW commit to origin AFTER `repo` cloned — `repo`'s
    // local HEAD and its cached `refs/remotes/origin/main` are now stale.
    const pusher = await fs.mkdtemp(path.join(os.tmpdir(), "ws-pusher-"));
    const originHead = await cloneAndCommit(origin, pusher, "second");
    await fs.rm(pusher, { recursive: true, force: true });
    expect(originHead).not.toBe(localHead);

    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({ projectPath: repo, runId: "r-fetch", slug: "s", dir });

    // Cut from the origin tip (post-fetch), NOT the stale local HEAD.
    expect(ws.baseRef).toBe(originHead);
    expect(await git(dir, "rev-parse", "HEAD")).toBe(originHead);

    // The operator's checkout is untouched: same branch, same (stale) HEAD, clean tree.
    expect(await git(repo, "rev-parse", "HEAD")).toBe(localHead);
    expect(await git(repo, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(await git(repo, "status", "--porcelain")).toBe("");
  });

  it("falls back to local HEAD when git fetch origin fails (offline)", async () => {
    const localHead = await cloneAndCommit(origin, repo, "initial");
    // Point origin at a path that doesn't exist — `git fetch origin` fails the
    // way it would on a genuinely offline machine (network/remote unreachable).
    await git(repo, "remote", "set-url", "origin", path.join(os.tmpdir(), "ws-does-not-exist"));

    const child = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const logger = { child: () => child };
    const svc = new WorkspaceService(passthroughBroker(), logger as never);
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({ projectPath: repo, runId: "r-offline", slug: "s", dir });

    expect(ws.baseRef).toBe(localHead);
    expect(await git(dir, "rev-parse", "HEAD")).toBe(localHead);
    expect(child.warn).toHaveBeenCalledWith(
      expect.stringMatching(/git fetch origin failed/),
      expect.anything(),
    );

    // The operator's checkout is still untouched.
    expect(await git(repo, "rev-parse", "HEAD")).toBe(localHead);
    expect(await git(repo, "status", "--porcelain")).toBe("");
  });

  it("cuts from origin/<projectBaseBranch> when it exists on origin", async () => {
    await cloneAndCommit(origin, repo, "initial");
    await git(repo, "checkout", "-b", "develop");
    await fs.writeFile(path.join(repo, "dev.txt"), "dev", "utf8");
    await git(repo, "add", "-A");
    await git(repo, "commit", "-m", "dev");
    await git(repo, "push", "origin", "develop");
    const developHead = await git(repo, "rev-parse", "HEAD");
    await git(repo, "checkout", "main");

    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({
      projectPath: repo,
      runId: "r-base",
      slug: "s",
      dir,
      projectBaseBranch: "develop",
    });
    expect(ws.baseRef).toBe(developHead);
    expect(await git(dir, "rev-parse", "HEAD")).toBe(developHead);
  });

  it("warns and cuts from the default branch when projectBaseBranch is not on origin", async () => {
    const mainHead = await cloneAndCommit(origin, repo, "initial");
    const child = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const svc = new WorkspaceService(passthroughBroker(), { child: () => child } as never);
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({
      projectPath: repo,
      runId: "r-base-missing",
      slug: "s",
      dir,
      projectBaseBranch: "nope",
    });
    expect(ws.baseRef).toBe(mainHead);
    expect(child.warn).toHaveBeenCalledWith(
      expect.stringMatching(/base branch not on origin/),
      expect.anything(),
    );
  });

  it("degrades gracefully when the project has no origin remote configured at all", async () => {
    // No `origin` remote at all (a bare local-only repo, e.g. a freshly `git init`ed
    // project never pushed anywhere) — `git fetch origin` fails immediately.
    await initRepo(repo);
    const headBefore = await git(repo, "rev-parse", "HEAD");
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    const dir = path.join(runDir, "worktree");
    const ws = await svc.createWorktree({ projectPath: repo, runId: "r-noorigin", slug: "s", dir });
    expect(ws.baseRef).toBe(headBefore);
  });
});

describe("WorkspaceService.clone (Phase 76)", () => {
  let origin: string;
  let dest: string;

  beforeEach(async () => {
    origin = await fs.mkdtemp(path.join(os.tmpdir(), "ws-clone-origin-"));
    await initRepo(origin);
    dest = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "ws-clone-dest-")), "cloned");
  });

  afterEach(async () => {
    await fs.rm(origin, { recursive: true, force: true });
    await fs.rm(path.dirname(dest), { recursive: true, force: true });
  });

  it("clones the remote into dir", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    await svc.clone(origin, dest);
    expect(await svc.isGitRepo(dest)).toBe(true);
    expect(await git(dest, "log", "--oneline", "-1")).toContain("initial");
  });

  it("throws WorkspaceSetupError when the remote doesn't exist", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    await expect(
      svc.clone(path.join(os.tmpdir(), "ws-clone-does-not-exist"), dest),
    ).rejects.toBeInstanceOf(WorkspaceSetupError);
  });
});

describe("WorkspaceService.openPr — draft mode (NS2 F0b)", () => {
  let origin: string;
  let repo: string;
  let ghArgs: string[] | null;

  beforeEach(async () => {
    origin = await fs.mkdtemp(path.join(os.tmpdir(), "ws-openpr-origin-"));
    repo = await fs.mkdtemp(path.join(os.tmpdir(), "ws-openpr-repo-"));
    await initBareOrigin(origin);
    await cloneAndCommit(origin, repo, "initial");
    await git(repo, "branch", "feat");
    ghArgs = null;
    // Real git calls pass through untouched; only the `gh` invocation is faked
    // (no network, no actual GitHub PR) so the test can assert the argv it built.
    vi.spyOn(gitExec, "exec").mockImplementation((async (
      cmd: string,
      args: readonly string[],
      opts: never,
    ) => {
      if (cmd === "gh") {
        ghArgs = [...args];
        return { stdout: "https://github.com/acme/app/pull/1\n", stderr: "" };
      }
      return exec(cmd, args as string[], opts);
    }) as typeof gitExec.exec);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(origin, { recursive: true, force: true });
    await fs.rm(repo, { recursive: true, force: true });
  });

  it("passes --draft to gh pr create when draft: true", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    const result = await svc.openPr({
      cwd: repo,
      branch: "feat",
      title: "t",
      body: "b",
      draft: true,
    });
    expect(result).toEqual({ url: "https://github.com/acme/app/pull/1" });
    expect(ghArgs).toContain("--draft");
  });

  it("passes --base to gh pr create only when baseBranch is set", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    await svc.openPr({ cwd: repo, branch: "feat", title: "t", body: "b", baseBranch: "develop" });
    expect(ghArgs).toEqual(expect.arrayContaining(["--base", "develop"]));
    await svc.openPr({ cwd: repo, branch: "feat", title: "t", body: "b" });
    expect(ghArgs).not.toContain("--base");
  });

  it("omits --draft when draft is false/absent (today's ready-for-review default)", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    await svc.openPr({ cwd: repo, branch: "feat", title: "t", body: "b" });
    expect(ghArgs).not.toContain("--draft");

    await svc.openPr({ cwd: repo, branch: "feat", title: "t", body: "b", draft: false });
    expect(ghArgs).not.toContain("--draft");
  });
  it("hands pr.open to the broker with verb, target and actor", async () => {
    const broker = passthroughBroker();
    const svc = new WorkspaceService(broker, fakeLogger as never);
    await svc.openPr({
      cwd: repo,
      branch: "feat",
      title: "t",
      body: "b",
      origin: { taskId: "t1" },
    });
    expect(broker.actions).toEqual([
      expect.objectContaining({
        verb: "pr.open",
        target: "origin feat",
        actor: "zibby",
        origin: { taskId: "t1" },
      }),
    ]);
  });

  it("pushes and opens nothing when the broker refuses", async () => {
    const refusing = {
      perform: async () => {
        throw new BrokerRefusedError("ZIBBY is paused");
      },
    } as unknown as BrokerService;
    const svc = new WorkspaceService(refusing, fakeLogger as never);
    expect(await svc.openPr({ cwd: repo, branch: "feat", title: "t", body: "b" })).toBeNull();
    expect(ghArgs).toBeNull();
    expect(await git(origin, "branch", "--list")).not.toMatch(/feat/);
  });

  it("refuses to push a default, base or shared branch, a refspec or a detached HEAD: nothing is pushed", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    await git(repo, "branch", "master");
    await git(repo, "branch", "develop");
    await git(repo, "branch", "trunk");
    await git(repo, "remote", "set-head", "origin", "--delete");
    await git(origin, "symbolic-ref", "HEAD", "refs/heads/trunk");
    await git(repo, "push", "origin", "trunk");
    await git(repo, "remote", "set-head", "origin", "trunk");
    const refused = [
      { branch: "main" },
      { branch: "master" },
      { branch: "develop", baseBranch: "develop" },
      { branch: "trunk" },
      { branch: "feat:main" },
      { branch: "-f" },
    ];
    for (const opts of refused) {
      expect(await svc.openPr({ cwd: repo, title: "t", body: "b", ...opts })).toBeNull();
    }
    await git(repo, "checkout", "--detach");
    expect(await svc.openPr({ cwd: repo, title: "t", body: "b" })).toBeNull();
    expect(ghArgs).toBeNull();
    const remote = await git(origin, "branch", "--list");
    expect(remote).not.toMatch(/master|develop|feat/);
  });
});

describe("WorkspaceService.openPr — GitLab merge request", () => {
  let origin: string;
  let repo: string;
  let glabArgs: string[] | null;
  let glabOut: string;

  beforeEach(async () => {
    origin = await fs.mkdtemp(path.join(os.tmpdir(), "ws-openmr-origin-"));
    repo = await fs.mkdtemp(path.join(os.tmpdir(), "ws-openmr-repo-"));
    await initBareOrigin(origin);
    await cloneAndCommit(origin, repo, "initial");
    await git(repo, "branch", "feat");
    glabArgs = null;
    glabOut = "Creating merge request...\nhttps://gl.example.com/grp/sub/app/-/merge_requests/12\n";
    vi.spyOn(gitExec, "exec").mockImplementation((async (
      cmd: string,
      args: readonly string[],
      opts: never,
    ) => {
      if (cmd === "glab") {
        glabArgs = [...args];
        return { stdout: glabOut, stderr: "" };
      }
      if (cmd === "gh") throw new Error("gh must not run for a gitlab project");
      return exec(cmd, args as string[], opts);
    }) as typeof gitExec.exec);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(origin, { recursive: true, force: true });
    await fs.rm(repo, { recursive: true, force: true });
  });

  const gitlab = { host: "gl.example.com", repo: "grp/sub/app" };

  it("runs glab mr create with argv values and parses the MR url", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    const result = await svc.openPr({
      cwd: repo,
      branch: "feat",
      title: "Fix; rm -rf /",
      body: "body $(x)",
      gitlab,
    });
    expect(result).toEqual({ url: "https://gl.example.com/grp/sub/app/-/merge_requests/12" });
    expect(glabArgs).toEqual([
      "mr",
      "create",
      "--title",
      "Fix; rm -rf /",
      "--description",
      "body $(x)",
      "--source-branch",
      "feat",
      "--yes",
      "-R",
      "gl.example.com/grp/sub/app",
    ]);
  });

  it("adds --draft in draft mode and never an auto-merge flag", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    await svc.openPr({ cwd: repo, branch: "feat", title: "t", body: "b", draft: true, gitlab });
    expect(glabArgs).toContain("--draft");
    expect(glabArgs?.join(" ")).not.toMatch(/auto-merge|remove-source-branch|squash|target-branch/);
  });

  it("passes --target-branch only when baseBranch is set", async () => {
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    await svc.openPr({
      cwd: repo,
      branch: "feat",
      title: "t",
      body: "b",
      gitlab,
      baseBranch: "develop",
    });
    expect(glabArgs).toEqual(expect.arrayContaining(["--target-branch", "develop"]));
  });

  it("soft-fails to null when glab prints no MR url", async () => {
    glabOut = "something went wrong\n";
    const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
    expect(
      await svc.openPr({ cwd: repo, branch: "feat", title: "t", body: "b", gitlab }),
    ).toBeNull();
  });
});

describe("WorkspaceService.pushRebased (todo-11)", () => {
  let root: string;
  let origin: string;
  let op: string;
  let wt: string;
  let featSha: string;
  const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
  const commit = async (dir: string, file: string, body: string): Promise<string> => {
    await fs.writeFile(path.join(dir, file), body, "utf8");
    await git(dir, "add", "-A");
    await git(dir, "commit", "-m", file);
    return git(dir, "rev-parse", "HEAD");
  };
  const remoteFeat = () => git(origin, "rev-parse", "refs/heads/feat");
  const push = (over: Partial<{ head: string; base: string }> = {}, expectedSha = featSha) =>
    svc.pushRebased({ cwd: wt, head: "feat", base: "main", expectedSha, ...over });

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-rebase-"));
    origin = path.join(root, "origin.git");
    op = path.join(root, "op");
    wt = path.join(root, "wt");
    await fs.mkdir(origin);
    await initBareOrigin(origin);
    await cloneAndCommit(origin, op, "base");
    await git(op, "checkout", "-b", "feat");
    featSha = await commit(op, "feat.txt", "feat\n");
    await git(op, "push", "origin", "feat");
    await git(op, "checkout", "main");
    await commit(op, "main2.txt", "main2\n");
    await git(op, "push", "origin", "main");
    await exec("git", ["clone", origin, wt]);
    await git(wt, "config", "user.email", "test@zibby.local");
    await git(wt, "config", "user.name", "ZIBBY Test");
    await git(wt, "checkout", "--detach", featSha);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("force-pushes a rebased head with a lease on the clicked sha", async () => {
    await git(wt, "rebase", "origin/main");
    const sha = await push();
    expect(sha).not.toBe(featSha);
    expect(await remoteFeat()).toBe(sha);
  });

  it("stacked PR: pushes a clean rebase --onto the merged parent's head (parent commits dropped)", async () => {
    // feat = base + parent commit + own commit; main squashes the parent.
    await git(op, "checkout", "-b", "stacked", "main~1");
    const parentSha = await commit(op, "parent.txt", "parent\n");
    const ownSha = await commit(op, "own.txt", "own\n");
    await git(op, "push", "origin", "stacked");
    await git(op, "checkout", "main");
    await commit(op, "parent.txt", "parent\n"); // the squash
    await git(op, "push", "origin", "main");
    await git(wt, "fetch", "origin");
    await git(wt, "checkout", "--detach", ownSha);
    await git(wt, "rebase", "--onto", "origin/main", parentSha);
    // Without the boundary the parent's commit counts as lost.
    await expect(
      svc.pushRebased({ cwd: wt, head: "stacked", base: "main", expectedSha: ownSha }),
    ).rejects.toThrow(/did not preserve/);
    const sha = await svc.pushRebased({
      cwd: wt,
      head: "stacked",
      base: "main",
      expectedSha: ownSha,
      dropBelow: parentSha,
    });
    expect(await git(origin, "rev-parse", "refs/heads/stacked")).toBe(sha);
  });

  it("never overwrites a push made after the click (lease)", async () => {
    await git(wt, "rebase", "origin/main");
    await git(op, "checkout", "feat");
    const theirs = await commit(op, "theirs.txt", "x\n");
    await git(op, "push", "origin", "feat");
    await expect(push()).rejects.toThrow();
    expect(await remoteFeat()).toBe(theirs);
  });

  it("refuses a head that is not on top of the base", async () => {
    await expect(push()).rejects.toThrow(/not on top of origin\/main/);
    expect(await remoteFeat()).toBe(featSha);
  });

  it("refuses to push the base branch", async () => {
    await expect(push({ head: "main" })).rejects.toThrow(/base branch/);
  });

  it("refuses a head with no commits of its own (the PR's changes are gone)", async () => {
    await git(wt, "checkout", "--detach", "origin/main");
    await expect(push()).rejects.toThrow(/did not preserve/);
    expect(await remoteFeat()).toBe(featSha);
  });

  it("refuses when the PR's commits are already in the base (empty old range)", async () => {
    const mainSha = await git(wt, "rev-parse", "origin/main");
    await git(wt, "checkout", "--detach", mainSha);
    await expect(push({}, mainSha)).rejects.toThrow(/no commits of its own/);
    expect(await remoteFeat()).toBe(featSha);
  });

  it("refuses while a rebase is still in progress", async () => {
    await commit(op, "feat.txt", "main side\n"); // add/add conflict with feat.txt
    await git(op, "push", "origin", "main");
    await git(wt, "fetch", "origin");
    await expect(git(wt, "rebase", "origin/main")).rejects.toThrow();
    await expect(push()).rejects.toThrow(/still in progress/);
    expect(await remoteFeat()).toBe(featSha);
  });
  const approved = (rebasedSha?: string) =>
    svc.pushRebased({
      cwd: wt,
      head: "feat",
      base: "main",
      expectedSha: featSha,
      allowRewrittenCommits: true,
      rebasedSha,
    });

  it("refuses a dropped commit unapproved, pushes it (n-1) when approved", async () => {
    await git(op, "checkout", "feat");
    featSha = await commit(op, "feat2.txt", "feat2\n");
    await git(op, "push", "origin", "feat");
    await git(wt, "fetch", "origin");
    await git(wt, "checkout", "--detach", featSha);
    await git(wt, "rebase", "origin/main");
    await git(wt, "reset", "--hard", "HEAD~1");
    await expect(push()).rejects.toThrow(/did not preserve/);
    expect(await remoteFeat()).toBe(featSha);
    const sha = await approved();
    expect(await remoteFeat()).toBe(sha);
  });

  it("refuses an extra commit (n+1) unapproved, pushes it when approved", async () => {
    await git(wt, "rebase", "origin/main");
    await commit(wt, "extra.txt", "extra\n");
    await expect(push()).rejects.toThrow(/1 before, 2 after/);
    expect(await remoteFeat()).toBe(featSha);
    const sha = await approved();
    expect(await remoteFeat()).toBe(sha);
  });

  it("refuses an approved head with no own commits beyond the base", async () => {
    await git(wt, "checkout", "--detach", "origin/main");
    await expect(approved()).rejects.toThrow(/no commits of its own beyond origin\/main/);
    expect(await remoteFeat()).toBe(featSha);
  });

  it("pushes a clean rebase of a PR that merged its base in (merge commit dropped)", async () => {
    await git(op, "checkout", "feat");
    await git(op, "merge", "--no-ff", "-m", "Merge main into feat", "main");
    featSha = await commit(op, "feat2.txt", "feat2\n");
    await git(op, "push", "origin", "feat");
    await git(wt, "fetch", "origin");
    await git(wt, "checkout", "--detach", featSha);
    await git(wt, "rebase", "origin/main");
    const sha = await push();
    expect(await remoteFeat()).toBe(sha);
  });

  it("pushes exactly the approved rebasedSha and refuses a moved worktree HEAD", async () => {
    await git(wt, "rebase", "origin/main");
    const rebased = await git(wt, "rev-parse", "HEAD");
    await commit(wt, "late.txt", "late\n");
    await expect(approved(rebased)).rejects.toThrow(/not the approved rebased head/);
    expect(await remoteFeat()).toBe(featSha);
    await git(wt, "reset", "--hard", rebased);
    expect(await approved(rebased)).toBe(rebased);
    expect(await remoteFeat()).toBe(rebased);
    await expect(approved("HEAD")).rejects.toThrow(/rebasedSha is not a full/);
  });

  it("refuses a rewritten commit unless the operator allowed it", async () => {
    await git(wt, "rebase", "origin/main");
    await fs.appendFile(path.join(wt, "feat.txt"), "sneaky\n");
    await git(wt, "commit", "-a", "--amend", "--no-edit");
    await expect(push()).rejects.toThrow(/changed or missing/);
    expect(await remoteFeat()).toBe(featSha);
    const sha = await svc.pushRebased({
      cwd: wt,
      head: "feat",
      base: "main",
      expectedSha: featSha,
      allowRewrittenCommits: true,
    });
    expect(await remoteFeat()).toBe(sha);
  });

  it("refuses an option-like base or head and a non-hex sha", async () => {
    await expect(push({ base: "--upload-pack=x" })).rejects.toThrow(/invalid base/);
    await expect(push({ head: "--force" })).rejects.toThrow(/invalid head/);
    await expect(
      svc.pushRebased({ cwd: wt, head: "feat", base: "main", expectedSha: "HEAD" }),
    ).rejects.toThrow(/40-char sha/);
  });

  it("refuses to push the remote default branch", async () => {
    await expect(push({ head: "main", base: "feat" })).rejects.toThrow(/default branch/);
  });

  it("refuses a dirty tree", async () => {
    await git(wt, "rebase", "origin/main");
    await fs.appendFile(path.join(wt, "feat.txt"), "dirty\n");
    await expect(push()).rejects.toThrow(/uncommitted/);
  });
});

describe("WorkspaceService.pushFastForward (PR inbox address-comments)", () => {
  let root: string;
  let origin: string;
  let op: string;
  let wt: string;
  let featSha: string;
  let fixSha: string;
  const svc = new WorkspaceService(passthroughBroker(), fakeLogger as never);
  const commit = async (dir: string, file: string, body: string): Promise<string> => {
    await fs.writeFile(path.join(dir, file), body, "utf8");
    await git(dir, "add", "-A");
    await git(dir, "commit", "-m", file);
    return git(dir, "rev-parse", "HEAD");
  };
  const remoteFeat = () => git(origin, "rev-parse", "refs/heads/feat");
  const push = (over: Partial<{ head: string; expectedSha: string; sha: string }> = {}) =>
    svc.pushFastForward({ cwd: wt, head: "feat", expectedSha: featSha, sha: fixSha, ...over });

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-ff-"));
    origin = path.join(root, "origin.git");
    op = path.join(root, "op");
    wt = path.join(root, "wt");
    await fs.mkdir(origin);
    await initBareOrigin(origin);
    await cloneAndCommit(origin, op, "base");
    await git(op, "checkout", "-b", "feat");
    featSha = await commit(op, "feat.txt", "feat\n");
    await git(op, "push", "origin", "feat");
    await exec("git", ["clone", origin, wt]);
    await git(wt, "config", "user.email", "test@zibby.local");
    await git(wt, "config", "user.name", "ZIBBY Test");
    await git(wt, "checkout", "--detach", featSha);
    fixSha = await commit(wt, "fix.txt", "review fix\n");
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("fast-forwards the PR head to the new commit", async () => {
    expect(await push()).toBe(fixSha);
    expect(await remoteFeat()).toBe(fixSha);
  });

  it("refuses when the clicked head is not an ancestor (history rewritten)", async () => {
    await git(wt, "checkout", "--detach", "origin/main");
    const rewritten = await commit(wt, "other.txt", "other\n");
    await expect(push({ sha: rewritten })).rejects.toThrow(/not on top of the clicked head/);
    expect(await remoteFeat()).toBe(featSha);
  });

  it("refuses when the remote moved meanwhile (non-fast-forward), never forces", async () => {
    const theirs = await commit(op, "theirs.txt", "x\n");
    await git(op, "push", "origin", "feat");
    await expect(push()).rejects.toThrow();
    expect(await remoteFeat()).toBe(theirs);
  });

  it("refuses a dirty worktree", async () => {
    await fs.appendFile(path.join(wt, "feat.txt"), "dirty\n");
    await expect(push()).rejects.toThrow(/uncommitted changes/);
    expect(await remoteFeat()).toBe(featSha);
  });

  it("refuses no new commits, a HEAD other than sha, and the default branch", async () => {
    await expect(push({ sha: featSha })).rejects.toThrow(/no new commits/);
    await expect(push({ sha: "f".repeat(40) })).rejects.toThrow(/is not the approved head/);
    await expect(push({ head: "main" })).rejects.toThrow(/default branch/);
    expect(await remoteFeat()).toBe(featSha);
  });

  it("refuses an option-like head and a non-hex sha", async () => {
    await expect(push({ head: "--force" })).rejects.toThrow(/invalid head/);
    await expect(push({ expectedSha: "HEAD" })).rejects.toThrow(/40-char sha/);
  });
});

describe("WorkspaceService.liveChanges (#19)", () => {
  const svc = new WorkspaceService(passthroughBroker());
  let dir: string;
  let repo: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ws-live-"));
    repo = path.join(dir, "repo");
    await fs.mkdir(repo);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  const commit = async (cwd: string, file: string): Promise<void> => {
    await fs.writeFile(path.join(cwd, file), file, "utf8");
    await git(cwd, "add", "-A");
    await git(cwd, "commit", "-m", file);
  };

  it("returns the branch and unpushed, uncommitted and untracked paths, not pushed ones", async () => {
    const origin = path.join(dir, "origin.git");
    await fs.mkdir(origin);
    await initBareOrigin(origin);
    const clone = path.join(dir, "clone");
    await cloneAndCommit(origin, clone, "pushed");
    await git(clone, "checkout", "-b", "zibby/x");
    await commit(clone, "unpushed.txt");
    await fs.writeFile(path.join(clone, "pushed.txt"), "edited", "utf8");
    await fs.writeFile(path.join(clone, "nový.txt"), "new", "utf8");

    const changes = await svc.liveChanges({ worktreePath: clone });
    expect(changes?.branch).toBe("zibby/x");
    expect(changes?.files.sort()).toEqual(["nový.txt", "pushed.txt", "unpushed.txt"]);

    await git(clone, "checkout", "--", "pushed.txt");
    expect((await svc.liveChanges({ worktreePath: clone }))?.files).not.toContain("pushed.txt");
  });

  it("without a remote returns only commits after baseRef, and no history without a base", async () => {
    await initRepo(repo);
    const baseRef = await git(repo, "rev-parse", "HEAD");
    await commit(repo, "mine.txt");

    expect((await svc.liveChanges({ worktreePath: repo, baseRef }))?.files).toEqual(["mine.txt"]);
    expect((await svc.liveChanges({ worktreePath: repo }))?.files).toEqual([]);
  });

  it("keeps a file list larger than exec's default 1 MB buffer", async () => {
    await initRepo(repo);
    const names = Array.from({ length: 5500 }, (_, i) => `${i}-${"n".repeat(200)}`);
    await Promise.all(names.map((n) => fs.writeFile(path.join(repo, n), "")));

    expect((await svc.liveChanges({ worktreePath: repo }))?.files).toHaveLength(5500);
  });

  it("returns null for a path that is no repo", async () => {
    expect(await svc.liveChanges({ worktreePath: repo })).toBeNull();
    expect(await svc.liveChanges({ worktreePath: path.join(dir, "gone") })).toBeNull();
  });
});
