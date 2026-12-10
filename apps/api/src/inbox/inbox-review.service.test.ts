import { BrokerRefusedError, type BrokerService } from "../broker/broker.service";
import { passthroughBroker } from "../broker/broker.testing";
import { stripEnvelopes } from "../shared/text/compose-prompt";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Integration, Project } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoGithubLinkError, ProjectNotFoundError } from "../projects/projects.errors";
import { ScheduledTasksStorageService } from "../tasks/scheduled-tasks.storage.service";
import {
  InboxReviewService,
  ReviewOutOfScopeError,
  ReviewRepoMismatchError,
  reviewTaskText,
} from "./inbox-review.service";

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

describe("InboxReviewService", () => {
  let dir: string;
  let storage: ScheduledTasksStorageService;
  let createTask: ReturnType<typeof vi.fn>;
  let register: ReturnType<typeof vi.fn>;
  let dropPrsCache: ReturnType<typeof vi.fn>;
  let fetchImpl: ReturnType<typeof vi.fn>;
  let integrations: Integration[];
  let service: InboxReviewService;
  let broker: ReturnType<typeof passthroughBroker>;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), "zibby-inbox-review-"));
    storage = new ScheduledTasksStorageService(path.join(dir, "tasks"));
    await storage.onModuleInit();
    integrations = [GITHUB];
    broker = passthroughBroker();
    createTask = vi.fn(async (input: { text: string }, _now: number, projectId: string) => ({
      outcome: "dispatched",
      runRef: "run_1",
      target: { kind: "agent", id: "code-reviewer", name: "code-reviewer" },
      task: await storage.createDispatched(
        "task_r1",
        input,
        "run_1",
        { kind: "agent", id: "code-reviewer", name: "code-reviewer" },
        Date.now(),
        projectId,
      ),
    }));
    register = vi.fn();
    dropPrsCache = vi.fn();
    fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    service = new InboxReviewService(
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
      broker,
      undefined,
      fetchImpl as unknown as typeof fetch,
    );
    service.onModuleInit();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it("registers the pr-review approval runner", () => {
    expect(register).toHaveBeenCalledWith("pr-review", expect.anything());
  });

  it("start creates a task with the explicit pr-review-quick target + trustedProjectId", async () => {
    const result = await service.start({
      projectId: "acme",
      repo: "Acme/App",
      number: 7,
      title: "Fix it",
    });
    expect(result).toEqual({ taskId: "task_r1" });
    const [input, , trustedProjectId, target, background] = createTask.mock.calls[0] ?? [];
    expect(trustedProjectId).toBe("acme");
    expect(target).toMatchObject({ kind: "workflow", id: "pr-review-quick" });
    expect(background).toBe(false);
    expect(input.title).toBe("Code review: acme/app#7 Fix it");
    expect(input.text).toContain("gh pr diff 7 --repo acme/app");
    expect(input.text).toContain("zibby-pr-review.md");
    expect(input.text).toMatch(/Do NOT post anything to GitHub/);
    expect((await storage.get("task_r1")).prReview).toEqual({
      repo: "acme/app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      state: "running",
    });
  });

  it("todo-16 — start(input, { auto: true }) stamps prReview.auto; a click never does", async () => {
    await service.start(
      { projectId: "acme", repo: "acme/app", number: 7, level: "tested" },
      { auto: true },
    );
    expect((await storage.get("task_r1")).prReview).toMatchObject({ state: "running", auto: true });
  });

  it("todo-16 — a failed head read falls back to the automation's headSha (dedupe holds)", async () => {
    const H = "d".repeat(40);
    await service.start(
      { projectId: "acme", repo: "acme/app", number: 7 },
      { auto: true, headSha: H },
    );
    expect((await storage.get("task_r1")).prReview?.headSha).toBe(H);
  });

  it("todo-16 — listPrFiles reads the PR's files with the project's token", async () => {
    fetchImpl.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          { filename: "src/a.ts", additions: 3, deletions: 1, status: "modified" },
          { filename: "README.md", additions: 1, deletions: 0 },
          { nope: true },
        ]),
        { status: 200 },
      ),
    );
    const files = await service.listPrFiles("acme", "Acme/App", 7);
    expect(files).toEqual([
      { filename: "src/a.ts", additions: 3, deletions: 1 },
      { filename: "README.md", additions: 1, deletions: 0 },
    ]);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://api.github.com/repos/acme/app/pulls/7/files?per_page=100");
    expect((init as RequestInit).headers).toMatchObject({ authorization: "Bearer tok" });
  });

  it("todo-16 — listPrFiles throws on an HTTP failure, a non-array body and a foreign repo", async () => {
    fetchImpl.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await expect(service.listPrFiles("acme", "acme/app", 7)).rejects.toThrow(/500/);
    fetchImpl.mockResolvedValueOnce(new Response("{}", { status: 200 }));
    await expect(service.listPrFiles("acme", "acme/app", 7)).rejects.toThrow();
    await expect(service.listPrFiles("acme", "evil/app", 7)).rejects.toThrow(
      ReviewRepoMismatchError,
    );
  });

  it.each([
    ["quick", "pr-review-quick"],
    ["thorough", "pr-review-thorough"],
    ["tested", "pr-review-tested"],
    ["browser", "pr-review-browser"],
  ] as const)(
    "level %s starts the %s workflow with a per-phase brief",
    async (level, workflowId) => {
      await service.start({
        projectId: "acme",
        repo: "acme/app",
        number: 7,
        title: "Fix it",
        level,
      });
      const [input, , trustedProjectId, target, background] = createTask.mock.calls[0] ?? [];
      expect(trustedProjectId).toBe("acme");
      expect(target).toMatchObject({ kind: "workflow", id: workflowId });
      expect(background).toBe(false);
      expect(input.title).toBe(
        level === "quick"
          ? "Code review: acme/app#7 Fix it"
          : `Code review (${level}): acme/app#7 Fix it`,
      );
      expect(input.text).toContain("gh pr checkout 7 --repo acme/app --detach");
      expect(input.text).toContain("## Phase `aggregate`");
      expect(input.text).toContain("## Phase `comment`");
      expect(input.text).toContain("context/input.md");
      expect(input.text).toMatch(/Do NOT post anything to GitHub/);
      expect(input.text).toContain("DATA LABEL: PR title");
      expect(stripEnvelopes(input.text)).not.toContain("Fix it");
      expect(input.text).toContain("Fix it");
      expect((await storage.get("task_r1")).prReview?.state).toBe("running");
    },
  );

  it("level browser briefs the browser phase and saves screenshots to the run", async () => {
    await service.start({ projectId: "acme", repo: "acme/app", number: 7, level: "browser" });
    const [input] = createTask.mock.calls[0] ?? [];
    expect(input.text).toContain("## Phase `browser`");
    expect(input.text).toContain("$ZIBBY_RUN_DIR/screenshots/");
  });

  it("asks every reviewing phase for findings sorted Critical → Important → Minor", () => {
    const text = reviewTaskText("acme/app", 7, "https://github.com/acme/app/pull/7", "Fix it");
    expect(text).toContain(
      "List findings sorted by severity, most critical first, each labelled `Critical`, `Important` or `Minor`",
    );
    expect(text).toContain("Keep every verified finding, in severity order");
    expect(text).toContain("`### <path>:<line> (<Critical|Important|Minor>)`");
  });

  it("start refuses an unknown project, a missing link and a foreign repo", async () => {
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
    expect(createTask).not.toHaveBeenCalled();
  });

  async function parked(): Promise<void> {
    await service.start({ projectId: "acme", repo: "acme/app", number: 7 });
    fetchImpl.mockClear(); // drop start's PR head read
    await storage.setPrReview("task_r1", (c) =>
      c ? { ...c, state: "awaiting-approval", body: "LGTM-ish", approvalId: "a1" } : c,
    );
  }

  it("approve posts the body as a COMMENT review with the project token", async () => {
    await parked();
    await service.post("task_r1");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/app/pulls/7/reviews",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ body: "LGTM-ish", event: "COMMENT" }),
        headers: expect.objectContaining({ authorization: "Bearer tok" }),
      }),
    );
    expect((await storage.get("task_r1")).prReview).toMatchObject({
      state: "posted",
      finishedAt: expect.any(String),
    });
    expect(dropPrsCache).toHaveBeenCalledOnce();
  });

  it("todo-10: posts the operator-picked event; the runner passes it from the approval", async () => {
    await parked();
    await service.post("task_r1", "REQUEST_CHANGES");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/app/pulls/7/reviews",
      expect.objectContaining({
        body: JSON.stringify({ body: "LGTM-ish", event: "REQUEST_CHANGES" }),
      }),
    );
  });

  it("brokers the review post: pr.review, the given actor", async () => {
    await parked();
    await service.post("task_r1", "COMMENT", undefined, "operator");
    expect(broker.actions).toEqual([
      expect.objectContaining({ verb: "pr.review", target: "acme/app#7", actor: "operator" }),
    ]);
  });

  it("posts nothing when the broker refuses: the review is marked failed", async () => {
    await parked();
    const refusing = {
      perform: async () => {
        throw new BrokerRefusedError("ZIBBY is paused");
      },
    } as unknown as BrokerService;
    Object.assign(broker, refusing);
    fetchImpl.mockClear();
    await expect(service.post("task_r1", "APPROVE")).rejects.toThrow(/broker/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await storage.get("task_r1")).prReview).toMatchObject({ state: "failed" });
  });

  it("a GitHub failure marks the review failed and throws", async () => {
    await parked();
    fetchImpl.mockResolvedValueOnce(new Response("{}", { status: 422 }));
    await expect(service.post("task_r1", "APPROVE")).rejects.toThrow(/HTTP 422/);
    expect((await storage.get("task_r1")).prReview).toMatchObject({ state: "failed" });
  });

  it("todo-10: a GitHub rejection's reason lands in the review note", async () => {
    await parked();
    fetchImpl.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: "Unprocessable Entity",
          errors: ["Can not approve your own pull request"],
        }),
        { status: 422 },
      ),
    );
    await expect(service.post("task_r1", "APPROVE")).rejects.toThrow(/HTTP 422/);
    const note = (await storage.get("task_r1")).prReview?.note;
    expect(note).toContain("Unprocessable Entity");
    expect(note).toContain("Can not approve your own pull request");
  });

  async function parkBody(body: string): Promise<void> {
    await service.start({ projectId: "acme", repo: "acme/app", number: 7 });
    fetchImpl.mockClear(); // drop start's PR head read
    await storage.setPrReview("task_r1", (c) =>
      c ? { ...c, state: "awaiting-approval", body, approvalId: "a1" } : c,
    );
  }
  const sentBody = (call = 0): Record<string, unknown> =>
    JSON.parse((fetchImpl.mock.calls[call]?.[1] as { body: string }).body);

  it("todo-22: findings go inline, the summary is the review body", async () => {
    await parkBody("Sum.\n\n### src/a.ts:42 (Important)\nCan we drop this?");
    await service.post("task_r1");
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(sentBody()).toEqual({
      body: "Sum.",
      event: "COMMENT",
      comments: [{ path: "src/a.ts", line: 42, side: "RIGHT", body: "Can we drop this?" }],
    });
    expect((await storage.get("task_r1")).prReview?.state).toBe("posted");
  });

  it("todo-36: an own review replaces the parked body; blank approves with no body key", async () => {
    await parkBody("Sum.\n\n### src/a.ts:42 (Important)\nCan we drop this?");
    await service.post("task_r1", "APPROVE", "");
    expect(sentBody()).toEqual({ event: "APPROVE" });
    expect((await storage.get("task_r1")).prReview?.state).toBe("posted");

    await storage.setPrReview("task_r1", (c) =>
      c ? { ...c, state: "awaiting-approval", body: "Sum.\n\n### a.ts:1 (Minor)\nx" } : c,
    );
    fetchImpl.mockClear();
    await service.post("task_r1", "COMMENT", "Mine.");
    expect(sentBody()).toEqual({ body: "Mine.", event: "COMMENT" });
  });

  it("todo-36: a parked blank own review (gate path) posts as a bodiless approve", async () => {
    await parkBody("");
    await service.post("task_r1", "APPROVE");
    expect(sentBody()).toEqual({ event: "APPROVE" });
  });

  it("todo-36: the runner posts the approval's own review", async () => {
    await parkBody("Sum.");
    const runner = register.mock.calls[0]?.[1] as {
      resume: (id: string, a: unknown) => Promise<void>;
    };
    await runner.resume("task_r1", { reviewEvent: "APPROVE", ownReview: true, reviewDocument: "" });
    expect(sentBody()).toEqual({ event: "APPROVE" });
  });

  it("todo-22: a range block sets start_line/start_side", async () => {
    await parkBody("Sum.\n\n### a.ts:2-4 (Minor)\nNit.");
    await service.post("task_r1");
    expect(sentBody().comments).toEqual([
      { path: "a.ts", start_line: 2, start_side: "RIGHT", line: 4, side: "RIGHT", body: "Nit." },
    ]);
  });

  it("todo-22: a rejected inline review is re-posted once as one body, with a note", async () => {
    await parkBody("Sum.\n\n### src/a.ts:42 (Important)\nCan we drop this?");
    fetchImpl.mockResolvedValueOnce(new Response("{}", { status: 422 }));
    await service.post("task_r1");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const second = sentBody(1);
    expect(second).toEqual({
      body: "Sum.\n\n`src/a.ts:42` Can we drop this?",
      event: "COMMENT",
    });
    expect(second).not.toHaveProperty("comments");
    const review = (await storage.get("task_r1")).prReview;
    expect(review?.state).toBe("posted");
    expect(review?.note).toMatch(/inline comments rejected/);
  });

  it("todo-22: both attempts rejected → failed and throws", async () => {
    await parkBody("Sum.\n\n### src/a.ts:42 (Important)\nCan we drop this?");
    fetchImpl
      .mockResolvedValueOnce(new Response("{}", { status: 422 }))
      .mockResolvedValueOnce(new Response("{}", { status: 422 }));
    await expect(service.post("task_r1")).rejects.toThrow(/HTTP 422/);
    expect((await storage.get("task_r1")).prReview?.state).toBe("failed");
  });

  it("todo-22: a body without blocks sends no comments key", async () => {
    await parkBody("Just a summary.");
    await service.post("task_r1");
    expect(sentBody()).toEqual({ body: "Just a summary.", event: "COMMENT" });
  });

  it("todo-22: start pins the PR head sha; post sends it as commit_id, also on the fold retry", async () => {
    const sha = "a".repeat(40);
    fetchImpl.mockResolvedValueOnce(
      new Response(JSON.stringify({ head: { sha } }), { status: 200 }),
    );
    await service.start({ projectId: "acme", repo: "acme/app", number: 7 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/app/pulls/7",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer tok" }),
      }),
    );
    expect((await storage.get("task_r1")).prReview?.headSha).toBe(sha);
    const [input] = createTask.mock.calls[0] ?? [];
    expect(input.text).toContain(`git checkout --detach ${sha}`);
    expect(input.text).toContain("`aaaaaaa`");
    await storage.setPrReview("task_r1", (c) =>
      c
        ? {
            ...c,
            state: "awaiting-approval",
            body: "Sum.\n\n### a.ts:1 (Minor)\nx",
            approvalId: "a1",
          }
        : c,
    );
    fetchImpl.mockClear();
    fetchImpl.mockResolvedValueOnce(new Response("{}", { status: 422 }));
    await service.post("task_r1");
    expect(sentBody(0).commit_id).toBe(sha);
    expect(sentBody(1).commit_id).toBe(sha);
  });

  it("todo-22: a failed PR head read starts the review without headSha", async () => {
    fetchImpl.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    await service.start({ projectId: "acme", repo: "acme/app", number: 7 });
    expect((await storage.get("task_r1")).prReview).not.toHaveProperty("headSha");
    const [input] = createTask.mock.calls[0] ?? [];
    expect(input.text).not.toContain("git checkout --detach");
    fetchImpl.mockClear();
    await storage.setPrReview("task_r1", (c) =>
      c ? { ...c, state: "awaiting-approval", body: "Sum.", approvalId: "a1" } : c,
    );
    await service.post("task_r1");
    expect(sentBody()).not.toHaveProperty("commit_id");
  });

  it("approve with nothing parked posts nothing; reject discards", async () => {
    await service.start({ projectId: "acme", repo: "acme/app", number: 7 });
    fetchImpl.mockClear();
    await service.post("task_r1");
    expect(fetchImpl).not.toHaveBeenCalled();
    await service.discard("task_r1");
    expect((await storage.get("task_r1")).prReview?.state).toBe("discarded");
  });

  describe("review scope: only files owned by my teams (CODEOWNERS)", () => {
    const routes = (codeowners: string | null, files: string[]) =>
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (url.pathname === "/repos/acme/app/pulls/7")
          return json({ head: { sha: "a".repeat(40) }, base: { ref: "develop" } });
        if (url.pathname === "/repos/acme/app/pulls/7/files")
          return json(files.map((filename) => ({ filename, additions: 1, deletions: 0 })));
        if (url.pathname === "/user") return json({ login: "me" });
        if (url.pathname === "/user/teams")
          return json([{ slug: "web", organization: { login: "acme" } }]);
        if (url.pathname === "/repos/acme/app/contents/.github/CODEOWNERS" && codeowners !== null) {
          expect(url.searchParams.get("ref")).toBe("develop");
          return new Response(codeowners, { status: 200 });
        }
        return new Response("", { status: 404 });
      });

    it("briefs every phase with only my teams' files", async () => {
      fetchImpl.mockImplementation(
        routes("* @acme/core\n/web/ @acme/web\n", ["web/a.ts", "api/b.ts", "web/c.ts"]),
      );
      await service.start({ projectId: "acme", repo: "acme/app", number: 7 });
      const [input] = createTask.mock.calls[0] ?? [];
      expect(input.text).toContain("Review scope");
      expect(input.text).toContain("  - `web/a.ts`\n  - `web/c.ts`");
      expect(input.text).not.toContain("`api/b.ts`");
      expect(input.text).toContain("1 other changed file");
      expect(input.text).toContain("`@acme/web`");
      expect(input.text).toContain(".github/CODEOWNERS@develop");
    });

    it("no CODEOWNERS → reviews everything, no scope section", async () => {
      fetchImpl.mockImplementation(routes(null, ["web/a.ts"]));
      await service.start({ projectId: "acme", repo: "acme/app", number: 7 });
      const [input] = createTask.mock.calls[0] ?? [];
      expect(input.text).not.toContain("Review scope");
    });

    it("none of the files are mine, auto start → ReviewOutOfScopeError, no task", async () => {
      fetchImpl.mockImplementation(routes("* @acme/core\n", ["api/b.ts"]));
      await expect(
        service.start({ projectId: "acme", repo: "acme/app", number: 7 }, { auto: true }),
      ).rejects.toThrow(ReviewOutOfScopeError);
      expect(createTask).not.toHaveBeenCalled();
    });

    it("none of the files are mine, operator click → full review with a note (explicit target wins)", async () => {
      fetchImpl.mockImplementation(routes("* @acme/core\n", ["api/b.ts"]));
      await service.start({ projectId: "acme", repo: "acme/app", number: 7 });
      const [input] = createTask.mock.calls[0] ?? [];
      expect(input.text).toContain("none of the 1 changed files is owned by the operator's teams");
      expect(input.text).toContain("review the whole PR");
    });

    it("carries previous_filename of a renamed file", async () => {
      fetchImpl.mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            { filename: "b.ts", previous_filename: "a.ts", additions: 0, deletions: 0 },
          ]),
          { status: 200 },
        ),
      );
      expect(await service.listPrFiles("acme", "acme/app", 7)).toEqual([
        { filename: "b.ts", previousFilename: "a.ts", additions: 0, deletions: 0 },
      ]);
    });

    it("keeps the brief within the task text limit for a huge scope", async () => {
      const many = Array.from({ length: 2000 }, (_, i) => `web/file-${i}.ts`);
      fetchImpl.mockImplementation(routes("* @acme/core\n/web/ @acme/web\n", [...many, "x.ts"]));
      await service.start({
        projectId: "acme",
        repo: "acme/app",
        number: 7,
        title: "t".repeat(300),
      });
      const [input] = createTask.mock.calls[0] ?? [];
      expect(input.text.length).toBeLessThanOrEqual(8000);
      expect(input.text).toMatch(/and \d+ more in-scope files/);
    });
  });
});
