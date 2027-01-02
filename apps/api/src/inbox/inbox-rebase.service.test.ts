import { stripEnvelopes } from "../shared/text/compose-prompt";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Integration, Project } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoGithubLinkError, ProjectNotFoundError } from "../projects/projects.errors";
import { ScheduledTasksStorageService } from "../tasks/scheduled-tasks.storage.service";
import { InboxRebaseService, PrRefusedError, findStackBoundary } from "./inbox-rebase.service";
import { ReviewRepoMismatchError } from "./inbox-review.service";

const PROJECT: Project = {
  id: "acme",
  name: "Acme",
  path: "~/acme",
  gitRemote: "git@github.com:acme/app.git",
};
const GITHUB = {
  id: "gh",
  config: { kind: "github", username: "me" },
} as unknown as Integration;

describe("InboxRebaseService", () => {
  let dir: string;
  let storage: ScheduledTasksStorageService;
  let createTask: ReturnType<typeof vi.fn>;
  let register: ReturnType<typeof vi.fn>;
  let registerStackRebaser: ReturnType<typeof vi.fn>;
  let dropPrsCache: ReturnType<typeof vi.fn>;
  let pushRebased: ReturnType<typeof vi.fn>;
  let pull: Record<string, unknown>;
  let graphql: { status: number; body: unknown };
  let fetchImpl: ReturnType<typeof vi.fn>;
  let integrations: Integration[];
  let service: InboxRebaseService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), "zibby-inbox-rebase-"));
    storage = new ScheduledTasksStorageService(path.join(dir, "tasks"));
    await storage.onModuleInit();
    integrations = [GITHUB];
    pull = {
      state: "open",
      node_id: "PR_node",
      mergeable: true,
      head: { ref: "feat", sha: "sha1", repo: { full_name: "acme/app" } },
      base: { ref: "main", repo: { full_name: "acme/app", default_branch: "main" } },
    };
    const target = { kind: "agent", id: "builder", name: "builder" } as const;
    createTask = vi.fn(async (input: { text: string }, _now: number, projectId: string) => ({
      outcome: "dispatched",
      runRef: "run_1",
      target,
      task: await storage.createDispatched(
        `task_b${createTask.mock.calls.length}`,
        input,
        "run_1",
        target,
        Date.now(),
        projectId,
      ),
    }));
    register = vi.fn();
    registerStackRebaser = vi.fn();
    dropPrsCache = vi.fn();
    pushRebased = vi.fn(async () => "newsha");
    graphql = { status: 200, body: { errors: [{ message: "merge conflict" }] } };
    fetchImpl = vi.fn(async (url: string) =>
      url.endsWith("/graphql")
        ? new Response(JSON.stringify(graphql.body), { status: graphql.status })
        : new Response(JSON.stringify(pull), { status: 200 }),
    );
    service = new InboxRebaseService(
      {
        get: async (id: string) => {
          if (id !== PROJECT.id) throw new ProjectNotFoundError(id);
          return PROJECT;
        },
      } as never,
      { resolveIntegrations: async () => integrations } as never,
      { read: async () => ({ token: "tok" }) } as never,
      { createTask } as never,
      storage,
      { register } as never,
      { dropPrsCache } as never,
      { pushRebased } as never,
      { registerStackRebaser } as never,
      undefined,
      fetchImpl as unknown as typeof fetch,
    );
    service.onModuleInit();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  const start = () =>
    service.start({ projectId: "acme", repo: "Acme/App", number: 7, title: "Fix it" });

  it("registers the pr-rebase approval runner", () => {
    expect(register).toHaveBeenCalledWith("pr-rebase", expect.anything());
  });

  describe("roadmap-stack trigger (todo-1)", () => {
    it("registers the stack rebaser on init", () => {
      expect(registerStackRebaser).toHaveBeenCalledOnce();
      expect(registerStackRebaser).toHaveBeenCalledWith(expect.any(Function));
    });

    it("startForProject stamps trigger roadmap-stack and uses the project's repo", async () => {
      await service.startForProject("acme", 7, "Child item");
      expect(createTask).toHaveBeenCalledOnce();
      expect(createTask.mock.calls[0]?.[0].title).toBe("Update: acme/app#7 Child item");
      expect((await storage.get("task_b1")).prRebase).toMatchObject({
        repo: "acme/app",
        number: 7,
        trigger: "roadmap-stack",
        state: "running",
      });
    });

    it("startForProject never takes GitHub's update-branch shortcut", async () => {
      graphql = { status: 200, body: { data: { updatePullRequestBranch: {} } } };
      await service.startForProject("acme", 7, "Child item");
      expect(fetchImpl.mock.calls.some(([u]) => String(u).endsWith("/graphql"))).toBe(false);
      expect(createTask).toHaveBeenCalledOnce();
    });

    it("the registered rebaser is startForProject", async () => {
      const rebaser = registerStackRebaser.mock.calls[0]?.[0] as (
        p: string,
        n: number,
        t: string,
      ) => Promise<void>;
      await rebaser("acme", 7, "Child item");
      expect((await storage.get("task_b1")).prRebase?.trigger).toBe("roadmap-stack");
    });

    it("startForProject refuses a second start while one is pending (the gate's de-dup)", async () => {
      await service.startForProject("acme", 7, "Child item");
      await expect(service.startForProject("acme", 7, "Child item")).rejects.toThrow(
        PrRefusedError,
      );
      expect(createTask).toHaveBeenCalledOnce();
    });

    it("a click-started rebase carries no trigger", async () => {
      await start();
      expect((await storage.get("task_b1")).prRebase?.trigger).toBeUndefined();
    });
  });

  const startRebase = () =>
    service.start({
      projectId: "acme",
      repo: "Acme/App",
      number: 7,
      title: "Fix it",
      method: "rebase",
    });

  it("GitHub's server-side update succeeding returns updated and creates no task", async () => {
    graphql = { status: 200, body: { data: { updatePullRequestBranch: {} } } };
    expect(await start()).toEqual({ updated: true });
    expect(createTask).not.toHaveBeenCalled();
    expect(dropPrsCache).toHaveBeenCalled();
    const call = fetchImpl.mock.calls.find(([u]) => String(u).endsWith("/graphql"));
    expect(JSON.parse(call?.[1].body).variables.input).toEqual({
      pullRequestId: "PR_node",
      expectedHeadOid: "sha1",
      updateMethod: "MERGE",
    });
    await startRebase();
    const last = fetchImpl.mock.calls.filter(([u]) => String(u).endsWith("/graphql")).pop();
    expect(JSON.parse(last?.[1].body).variables.input.updateMethod).toBe("REBASE");
  });

  it("a refused GitHub update falls back to the merge brief by default", async () => {
    expect(await start()).toEqual({ taskId: "task_b1" });
    const text: string = createTask.mock.calls[0]?.[0].text ?? "";
    expect(text).toContain("git merge --no-ff origin/main");
    expect(text).toContain("Merge branch 'main' into feat");
    expect(text).not.toContain("rerere");
    expect((await storage.get("task_b1")).prRebase?.method).toBe("merge");
  });

  it("a non-200 GraphQL answer falls back too, with the rebase brief for method rebase", async () => {
    graphql = { status: 502, body: {} };
    expect(await startRebase()).toEqual({ taskId: "task_b1" });
    expect(createTask.mock.calls[0]?.[0].text).toContain("rerere.enabled=true");
    expect((await storage.get("task_b1")).prRebase?.method).toBe("rebase");
  });

  it("start creates a rebase agent task and stamps the GitHub refs", async () => {
    expect(await startRebase()).toEqual({ taskId: "task_b1" });
    const [input, , trustedProjectId, target, background] = createTask.mock.calls[0] ?? [];
    expect(trustedProjectId).toBe("acme");
    expect(target).toMatchObject({
      kind: "agent",
      id: "builder",
      skills: ["rebase-resolver"],
      model: "sonnet",
      thinking: "medium",
      report: "zibby-pr-rebase.md",
    });
    expect(background).toBe(false);
    expect(input.title).toBe("Rebase: acme/app#7 Fix it");
    expect(input.text).toContain("git checkout --detach sha1");
    expect(input.text).toContain("rerere.enabled=true");
    expect(input.text).toContain("rebase origin/main");
    expect(input.text).toContain("squash them first");
    expect(input.text).toContain("Conflicts: none");
    expect(input.text).toMatch(/Do NOT push/);
    expect(input.text).toContain("DATA LABEL: PR title");
    expect(stripEnvelopes(input.text)).not.toContain("Fix it");
    expect(input.text).toContain("Fix it");
    expect((await storage.get("task_b1")).prRebase).toEqual({
      repo: "acme/app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      head: "feat",
      base: "main",
      headSha: "sha1",
      conflictAtStart: false,
      method: "rebase",
      state: "running",
    });
  });

  describe("stacked PR (rebase --onto the merged parent's head)", () => {
    const own = "c".repeat(40);
    const parent = "a".repeat(40);
    let commitsRes: { status: number; body: unknown };
    let closedRes: { status: number; body: unknown };
    beforeEach(() => {
      commitsRes = { status: 200, body: [{ sha: parent }, { sha: "b".repeat(40) }, { sha: own }] };
      closedRes = {
        status: 200,
        body: [{ number: 5, merged_at: "2026-01-01T00:00:00Z", head: { sha: parent } }],
      };
      const prev = fetchImpl.getMockImplementation();
      fetchImpl.mockImplementation(async (url: string) => {
        if (url.includes("/pulls/7/commits")) {
          return new Response(JSON.stringify(commitsRes.body), { status: commitsRes.status });
        }
        if (url.includes("/pulls?state=closed")) {
          return new Response(JSON.stringify(closedRes.body), { status: closedRes.status });
        }
        return (prev as (u: string) => Promise<Response>)(url);
      });
    });

    it("skips GitHub's update, briefs rebase --onto and stamps the boundary", async () => {
      expect(await start()).toEqual({ taskId: "task_b1" }); // merge requested, rebase used
      expect(fetchImpl.mock.calls.some(([u]) => String(u).endsWith("/graphql"))).toBe(false);
      const text: string = createTask.mock.calls[0]?.[0].text ?? "";
      expect(text).toContain(`rebase --onto origin/main ${parent}`);
      expect(text).toContain(`git rev-list --count --no-merges ${parent}..HEAD`);
      expect(text).toContain(`git reset --soft ${parent} && git commit`);
      expect(text).toContain("already-merged parent PR #5");
      expect(text).not.toContain("git merge --no-ff");
      const rec = (await storage.get("task_b1")).prRebase;
      expect(rec).toMatchObject({ method: "rebase", stackBoundary: parent, stackParent: 5 });
    });

    it("an API failure on the pulls list behaves exactly like before", async () => {
      closedRes = { status: 500, body: {} };
      expect(await start()).toEqual({ taskId: "task_b1" });
      expect(fetchImpl.mock.calls.some(([u]) => String(u).endsWith("/graphql"))).toBe(true);
      expect(createTask.mock.calls[0]?.[0].text).toContain("git merge --no-ff origin/main");
      const rec = (await storage.get("task_b1")).prRebase;
      expect(rec?.method).toBe("merge");
      expect(rec).not.toHaveProperty("stackBoundary");
    });
  });

  describe("findStackBoundary", () => {
    const sha = (c: string) => c.repeat(40);
    const commits = [sha("a"), sha("b"), sha("c"), sha("d")];
    it("no candidates", () => {
      expect(findStackBoundary(commits, [])).toBeNull();
      expect(findStackBoundary(commits, [{ number: 1, headSha: sha("z") }])).toBeNull();
    });
    it("one parent", () => {
      expect(findStackBoundary(commits, [{ number: 1, headSha: sha("b") }])).toEqual({
        sha: sha("b"),
        parent: 1,
      });
    });
    it("two stacked parents: picks the later one in the commit list", () => {
      const pulls = [
        { number: 1, headSha: sha("a") },
        { number: 2, headSha: sha("c") },
      ];
      expect(findStackBoundary(commits, pulls)).toEqual({ sha: sha("c"), parent: 2 });
      expect(findStackBoundary(commits, pulls.reverse())).toEqual({ sha: sha("c"), parent: 2 });
    });
    it("ignores a candidate equal to the PR head", () => {
      expect(findStackBoundary(commits, [{ number: 1, headSha: sha("d") }])).toBeNull();
    });
  });

  it("the brief's first-line rule matches the rebase-resolver report contract", async () => {
    await startRebase();
    const text: string = createTask.mock.calls[0]?.[0].text ?? "";
    expect(text).toContain("`Conflicts: aborted` followed by the reason");
    expect(text).toContain("`Conflicts: <n> files, checks failed`");
    expect(text).toContain(
      "`Conflicts: <n> files` when you resolved conflicts and the quick checks passed",
    );
    expect(text).toMatch(/`Conflicts: none` ONLY for a complete, conflict-free rebase/);
    expect(text).toContain("A conflict-free rebase runs no checks");
    expect(text).toMatch(/Do NOT run test suites/);
  });

  it("refuses a second start while a rebase of the same PR is in flight (422)", async () => {
    await start();
    await expect(start()).rejects.toThrow(/already running/);
    await storage.setPrRebase("task_b1", (c) => (c ? { ...c, state: "awaiting-approval" } : c));
    await expect(start()).rejects.toThrow(PrRefusedError);
    expect(createTask).toHaveBeenCalledOnce();
    // Another PR is not blocked.
    await service.start({ projectId: "acme", repo: "acme/app", number: 8 });
    expect(createTask).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      "a finished rebase",
      async () =>
        storage.setPrRebase("task_b1", (c) => (c ? { ...c, state: "pushed" as const } : c)),
    ],
    ["a dead running one", async () => storage.markFailed("task_b1", "boom")],
  ])("allows a new start after %s", async (_name, settle) => {
    await start();
    await settle();
    expect(await start()).toEqual({ taskId: "task_b2" });
  });

  it.each([false, null])("mergeable %j at the click → conflictAtStart", async (mergeable) => {
    pull.mergeable = mergeable;
    await start();
    expect((await storage.get("task_b1")).prRebase?.conflictAtStart).toBe(true);
  });

  it.each([
    ["a fork head", { head: { ref: "feat", sha: "s", repo: { full_name: "evil/app" } } }, /fork/],
    ["a deleted head repo", { head: { ref: "feat", sha: "s", repo: null } }, /fork/],
    ["a closed PR", { state: "closed" }, /not an open PR/],
    [
      "a head that is the default branch",
      {
        head: { ref: "main", sha: "s", repo: { full_name: "acme/app" } },
        base: { ref: "release", repo: { full_name: "acme/app", default_branch: "main" } },
      },
      /base or default branch/,
    ],
  ])("refuses %s with a clear 422 reason", async (_name, over, reason) => {
    Object.assign(pull, over);
    await expect(start()).rejects.toThrow(PrRefusedError);
    await expect(start()).rejects.toThrow(reason);
    expect(createTask).not.toHaveBeenCalled();
  });

  it("refuses an unknown project, a foreign repo and a missing link", async () => {
    await expect(service.start({ projectId: "nope", repo: "acme/app", number: 1 })).rejects.toThrow(
      ProjectNotFoundError,
    );
    await expect(service.start({ projectId: "acme", repo: "evil/app", number: 1 })).rejects.toThrow(
      ReviewRepoMismatchError,
    );
    integrations = [];
    await expect(service.start({ projectId: "acme", repo: "acme/app", number: 1 })).rejects.toThrow(
      NoGithubLinkError,
    );
  });

  async function parked(): Promise<void> {
    await start();
    await storage.setPrRebase("task_b1", (c) =>
      c
        ? {
            ...c,
            state: "awaiting-approval",
            report: "Conflicts: 1 files",
            worktree: "/wt",
            approvalId: "a1",
          }
        : c,
    );
  }

  it("approve pushes from the run's worktree with the clicked sha as lease", async () => {
    await parked();
    await service.push("task_b1");
    expect(pushRebased).toHaveBeenCalledWith({
      cwd: "/wt",
      head: "feat",
      base: "main",
      expectedSha: "sha1",
      origin: { taskId: "task_b1" },
      allowRewrittenCommits: true,
    });
    expect((await storage.get("task_b1")).prRebase).toMatchObject({
      state: "pushed",
      note: "newsha",
    });
    expect(dropPrsCache).toHaveBeenCalledOnce();
  });

  it("approve passes the verified rebasedSha to pushRebased", async () => {
    await parked();
    await storage.setPrRebase("task_b1", (c) => (c ? { ...c, rebasedSha: "f".repeat(40) } : c));
    await service.push("task_b1");
    expect(pushRebased).toHaveBeenCalledWith(
      expect.objectContaining({ rebasedSha: "f".repeat(40) }),
    );
  });

  it("a refused push marks the rebase failed with git's reason and throws", async () => {
    await parked();
    pushRebased.mockRejectedValueOnce(new Error("stale info"));
    await expect(service.push("task_b1")).rejects.toThrow(/stale info/);
    expect((await storage.get("task_b1")).prRebase).toMatchObject({
      state: "failed",
      note: "stale info",
    });
  });

  it("a clean (on-the-spot) approval forbids rewritten commits", async () => {
    await start();
    await storage.setPrRebase("task_b1", (c) =>
      c
        ? {
            ...c,
            state: "awaiting-approval",
            report: "Conflicts: none\nok",
            worktree: "/wt",
            approvalId: "a1",
          }
        : c,
    );
    await service.push("task_b1");
    expect(pushRebased).toHaveBeenCalledWith(
      expect.objectContaining({ allowRewrittenCommits: false }),
    );
  });

  it("approve with nothing parked pushes nothing and leaves it running", async () => {
    await start();
    await service.push("task_b1");
    expect(pushRebased).not.toHaveBeenCalled();
    expect((await storage.get("task_b1")).prRebase?.state).toBe("running");
  });

  it("reject discards", async () => {
    await parked();
    await service.discard("task_b1");
    expect((await storage.get("task_b1")).prRebase?.state).toBe("discarded");
    expect(pushRebased).not.toHaveBeenCalled();
  });

  it("a second push after the claim does not push again nor overwrite pushed", async () => {
    await parked();
    let release: (sha: string) => void = () => undefined;
    pushRebased.mockImplementationOnce(() => new Promise<string>((r) => (release = r)));
    const first = service.push("task_b1");
    await vi.waitFor(() => expect(pushRebased).toHaveBeenCalledOnce());
    await service.push("task_b1"); // in flight: state is the claim, no-op
    release("newsha");
    await first;
    await service.push("task_b1"); // after pushed: no-op
    expect(pushRebased).toHaveBeenCalledOnce();
    expect((await storage.get("task_b1")).prRebase).toMatchObject({
      state: "pushed",
      note: "newsha",
    });
  });

  it.each(["running", "pushed", "discarded", "failed"] as const)(
    "a stray approve on a %s rebase leaves it untouched",
    async (state) => {
      await start();
      await storage.setPrRebase("task_b1", (c) => (c ? { ...c, state, worktree: "/wt" } : c));
      await service.push("task_b1");
      expect(pushRebased).not.toHaveBeenCalled();
      expect((await storage.get("task_b1")).prRebase?.state).toBe(state);
    },
  );

  it.each(["running", "pushed", "failed"] as const)(
    "reject on a %s rebase is a no-op",
    async (state) => {
      await start();
      await storage.setPrRebase("task_b1", (c) => (c ? { ...c, state } : c));
      await service.discard("task_b1");
      expect((await storage.get("task_b1")).prRebase?.state).toBe(state);
    },
  );

  it.each([
    ["head", { head: { ref: "--upload-pack=x", sha: "s", repo: { full_name: "acme/app" } } }],
    ["head", { head: { ref: "fe at", sha: "s", repo: { full_name: "acme/app" } } }],
    ["base", { base: { ref: "-x", repo: { full_name: "acme/app", default_branch: "main" } } }],
  ])("refuses an unsafe %s branch name", async (_n, over) => {
    Object.assign(pull, over);
    await expect(start()).rejects.toThrow(PrRefusedError);
    expect(createTask).not.toHaveBeenCalled();
  });
});
