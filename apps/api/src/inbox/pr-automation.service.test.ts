import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type AutomationToggles,
  type Company,
  type InboxPr,
  type ScheduledTask,
  type SystemConfig,
} from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AutopilotService } from "../autopilot/autopilot.service";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { ReviewOutOfScopeError } from "./inbox-review.service";
import { PR_AUTOMATION_MAX_STARTS_PER_TICK, PrAutomationService } from "./pr-automation.service";

const fakeLogger = {
  child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
};

const A = "a".repeat(40);
const B = "b".repeat(40);

function pr(over: Partial<InboxPr> = {}): InboxPr {
  return {
    source: "github",
    number: 7,
    title: "Add thing",
    url: "https://github.com/acme/app/pull/7",
    repo: "acme/app",
    author: "someone",
    createdAt: "2026-10-24T00:00:00.000Z",
    draft: false,
    ci: "passing",
    review: "none",
    mergeable: true,
    bucket: "to-review",
    blocker: "awaiting-review",
    section: "needs-your-review",
    projectId: "p1",
    headSha: A,
    headRef: "feat",
    reviewTeams: ["acme/p1-team"],
    ...over,
  };
}

const mine = (over: Partial<InboxPr> = {}) =>
  pr({
    bucket: "mine",
    review: "changes-requested",
    unresolvedThreads: 2,
    awaitingThreads: 2,
    blocker: "changes-requested",
    section: "needs-action",
    reviewTeams: undefined,
    authorTeams: ["acme/p1-team"],
    ...over,
  });

function reviewTask(
  headSha: string | undefined,
  state: NonNullable<ScheduledTask["prReview"]>["state"],
  over: Partial<ScheduledTask> = {},
): ScheduledTask {
  return {
    id: `t_r_${state}_${headSha ?? "none"}`,
    status: "dispatched",
    createdAt: "2026-10-24T00:00:00.000Z",
    prReview: {
      repo: "acme/app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      state,
      ...(headSha ? { headSha } : {}),
    },
    ...over,
  } as ScheduledTask;
}

function addressTask(
  headSha: string,
  state: NonNullable<ScheduledTask["prAddressComments"]>["state"],
  over: Partial<ScheduledTask> = {},
  fix: Partial<NonNullable<ScheduledTask["prAddressComments"]>> = {},
): ScheduledTask {
  return {
    id: `t_a_${state}_${headSha}`,
    status: "dispatched",
    createdAt: "2026-10-24T00:00:00.000Z",
    prAddressComments: {
      repo: "acme/app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      head: "feat",
      base: "main",
      headSha,
      state,
      ...fix,
    },
    ...over,
  } as ScheduledTask;
}

describe("PrAutomationService (todo-16)", () => {
  let prs: InboxPr[];
  let tasks: ScheduledTask[];
  // Per-project team overrides (the stub maps teamId === project id), company overrides by id.
  let configs: Record<string, Partial<AutomationToggles>>;
  let companyTree: Record<string, Partial<AutomationToggles>>;
  let companyByProject: Record<string, Company>;
  let company: Company | undefined;
  let autopilotOn: boolean;
  let inbox: { listPrs: ReturnType<typeof vi.fn> };
  let review: { start: ReturnType<typeof vi.fn>; listPrFiles: ReturnType<typeof vi.fn> };
  let address: { start: ReturnType<typeof vi.fn> };
  let activity: { record: ReturnType<typeof vi.fn> };
  let taskCounter: number;

  const autopilot = {
    automationFor: ({ companyId, teamId }: { companyId?: string; teamId?: string }) => {
      if (teamId === "broken") throw new Error("unsafe id");
      const off = { autoImplement: false, autoReview: false, autoAddressComments: false };
      if (!autopilotOn) return off;
      return {
        ...off,
        ...(companyId ? companyTree[companyId] : {}),
        ...(teamId ? configs[teamId] : {}),
      };
    },
  };

  const make = (sys: Partial<SystemConfig> = {}, ap: unknown = autopilot) =>
    new PrAutomationService(
      inbox as never,
      review as never,
      address as never,
      { list: async () => tasks } as never,
      {
        get: async (id: string) => ({ id, name: id, path: `/repos/${id}`, teamId: id }),
        list: async () =>
          Object.keys(configs).map((id) => ({ id, name: id, path: `/repos/${id}` })),
      } as never,
      { resolveCompany: async (p: { id: string }) => companyByProject[p.id] ?? company } as never,
      {
        list: async () => Object.keys(configs).map((id) => ({ id, name: id, slug: `${id}-team` })),
      } as never,
      ap as never,
      activity as never,
      fakeSystemConfigStore(sys),
      { register: () => {} } as never,
      fakeLogger as never,
    );

  beforeEach(() => {
    prs = [pr()];
    tasks = [];
    configs = { p1: { autoReview: true, autoAddressComments: true } };
    company = undefined;
    companyTree = {};
    companyByProject = {};
    autopilotOn = true;
    taskCounter = 0;
    inbox = { listPrs: vi.fn(async () => ({ prs, errors: [] })) };
    review = {
      start: vi.fn(async () => ({ taskId: `task_${++taskCounter}` })),
      listPrFiles: vi.fn(async () => [{ filename: "src/util.ts", additions: 3, deletions: 1 }]),
    };
    address = { start: vi.fn(async () => ({ taskId: `task_${++taskCounter}` })) };
    activity = { record: vi.fn(async () => {}) };
  });

  describe("project layer (real AutopilotService)", () => {
    const realAutopilot = async (
      teams: Record<string, { autoReview: "manual" | "semi" | "auto" }>,
      projects: Record<string, { autoReview: "manual" | "semi" | "auto" }>,
    ) => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pr-auto-project-"));
      const svc = new AutopilotService(dir);
      await svc.onModuleInit();
      await svc.set(
        {
          mode: "auto",
          automation: {
            companies: {},
            teams,
            projects,
          },
        },
        "operator",
      );
      return svc;
    };

    it("a project manual beats a team auto at every team place of the PR", async () => {
      configs = { p1: {}, p2: {} };
      prs = [pr({ reviewTeams: ["acme/p1-team", "acme/p2-team"] })];
      const ap = await realAutopilot(
        { p1: { autoReview: "auto" }, p2: { autoReview: "auto" } },
        { p1: { autoReview: "manual" } },
      );
      expect(await make({}, ap).tick()).toEqual({ started: 0 });
      expect(review.start).not.toHaveBeenCalled();
    });

    it("a project auto starts a review with no team or company exception", async () => {
      const ap = await realAutopilot({}, { p1: { autoReview: "auto" } });
      expect(await make({}, ap).tick()).toEqual({ started: 1 });
      expect(review.start).toHaveBeenCalledWith(expect.anything(), {
        auto: true,
        headSha: A,
        autopilotAt: [{ teamId: "p1", projectId: "p1" }],
      });
    });
  });

  describe("auto review", () => {
    it("starts a review at the level chosen from the PR's files, stamped auto", async () => {
      review.listPrFiles.mockResolvedValue([
        { filename: "src/App.tsx", additions: 1, deletions: 0 },
      ]);
      const result = await make().tick();
      expect(result).toEqual({ started: 1 });
      expect(review.listPrFiles).toHaveBeenCalledWith("p1", "acme/app", 7);
      expect(review.start).toHaveBeenCalledWith(
        { projectId: "p1", repo: "acme/app", number: 7, title: "Add thing", level: "browser" },
        { auto: true, headSha: A, autopilotAt: [{ teamId: "p1", projectId: "p1" }] },
      );
    });

    it("a failed files fetch falls back to quick", async () => {
      review.listPrFiles.mockRejectedValue(new Error("HTTP 500"));
      await make().tick();
      expect(review.start).toHaveBeenCalledWith(
        expect.objectContaining({ level: "quick" }),
        expect.objectContaining({ auto: true, headSha: A }),
      );
    });

    it("records a pr-automation-started activity with the spec's summary and refs", async () => {
      await make().tick();
      expect(activity.record).toHaveBeenCalledWith({
        kind: "pr-automation-started",
        summary: "auto review (tested) acme/app#7",
        refs: { projectId: "p1", taskId: "task_1", itemId: "acme/app#7" },
      });
    });

    it("review-scope: a PR with none of my teams' files is skipped once per head — recorded, not counted", async () => {
      review.start.mockRejectedValue(
        new ReviewOutOfScopeError("acme/app", 7, {
          kind: "none",
          files: 2,
          source: "CODEOWNERS@main",
        }),
      );
      const svc = make();
      expect(await svc.tick()).toEqual({ started: 0 });
      expect(activity.record).toHaveBeenCalledWith({
        kind: "pr-review-skipped",
        summary: expect.stringContaining(
          "auto review skipped acme/app#7: None of the 2 changed files",
        ),
        refs: { projectId: "p1", itemId: "acme/app#7" },
      });
      await svc.tick();
      expect(review.start).toHaveBeenCalledTimes(1);
      expect(activity.record).toHaveBeenCalledTimes(1);
    });

    it("does nothing when the effective autoReview is off (the global default)", async () => {
      configs = { p1: {} };
      await make().tick();
      expect(review.start).not.toHaveBeenCalled();
    });

    it("inherits autoReview from the company's Autopilot override", async () => {
      configs = { p1: {} };
      company = { id: "co", name: "Co" };
      companyTree = { co: { autoReview: true } };
      await make().tick();
      expect(review.start).toHaveBeenCalledTimes(1);
    });

    it("a team's explicit false beats the company override", async () => {
      configs = { p1: { autoReview: false } };
      company = { id: "co", name: "Co" };
      companyTree = { co: { autoReview: true } };
      await make().tick();
      expect(review.start).not.toHaveBeenCalled();
    });

    it.each([
      ["a draft", { draft: true }],
      ["the operator's own PR", { bucket: "mine" as const }],
      ["a PR already reviewed by you", { bucket: "reviewed" as const }],
      ["an unknown head", { headSha: undefined }],
    ])("skips %s", async (_label, over) => {
      prs = [pr(over)];
      await make().tick();
      expect(review.start).not.toHaveBeenCalled();
    });

    it.each(["running", "awaiting-approval", "posted", "discarded", "failed"] as const)(
      "skips when a review task for the same head exists (%s)",
      async (state) => {
        tasks = [reviewTask(A, state)];
        await make().tick();
        expect(review.start).not.toHaveBeenCalled();
      },
    );

    it.each(["running", "awaiting-approval"] as const)(
      "skips while any review of the PR is %s, even of an older head",
      async (state) => {
        tasks = [reviewTask(B, state)];
        await make().tick();
        expect(review.start).not.toHaveBeenCalled();
      },
    );

    it.each(["posted", "failed", "discarded"] as const)(
      "starts again once the head changed (old head %s)",
      async (state) => {
        tasks = [reviewTask(B, state)];
        await make().tick();
        expect(review.start).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ["a fork PR with a UI file", undefined, "src/App.tsx", "thorough"],
      ["a fork PR with code", undefined, "src/util.ts", "thorough"],
      ["a same-repo PR with a UI file", "feat", "src/App.tsx", "browser"],
      ["a same-repo PR with code", "feat", "src/util.ts", "tested"],
      ["a fork PR with docs only", undefined, "README.md", "quick"],
    ] as const)(
      "I1 — %s (head ref %s, file %s) → %s: an auto review never runs fork PR code",
      async (_label, headRef, filename, level) => {
        prs = [pr({ headRef })];
        review.listPrFiles.mockResolvedValue([{ filename, additions: 1, deletions: 0 }]);
        await make().tick();
        expect(review.start).toHaveBeenCalledWith(
          expect.objectContaining({ level }),
          expect.objectContaining({ auto: true, headSha: A }),
        );
      },
    );

    it("a PR requesting another team's review is not reviewed, though the project is the team's", async () => {
      prs = [pr({ reviewTeams: ["acme/core"], reviewTeam: "acme/core" })];
      await make().tick();
      expect(review.start).not.toHaveBeenCalled();
    });

    it("a PR authored by a team member counts as the team's", async () => {
      prs = [pr({ reviewTeams: undefined, reviewReason: "direct", authorTeams: ["acme/p1-team"] })];
      await make().tick();
      expect(review.start).toHaveBeenCalledTimes(1);
    });

    it("a PR of several teams is reviewed when any of them has autoReview on", async () => {
      configs = { p1: { autoReview: false }, p2: { autoReview: true } };
      prs = [pr({ reviewTeams: ["acme/p1-team", "acme/p2-team"] })];
      await make().tick();
      expect(review.start).toHaveBeenCalledTimes(1);
    });

    it("a review of another PR does not block this one", async () => {
      const other = reviewTask(A, "running");
      tasks = [{ ...other, prReview: { repo: "acme/app", number: 8, url: "u", state: "running" } }];
      await make().tick();
      expect(review.start).toHaveBeenCalledTimes(1);
    });
  });

  describe("auto address comments", () => {
    beforeEach(() => {
      prs = [mine()];
    });

    it("starts address-comments on the operator's PR with changes requested, auto: true", async () => {
      const result = await make().tick();
      expect(result).toEqual({ started: 1 });
      expect(address.start).toHaveBeenCalledWith(
        { projectId: "p1", repo: "acme/app", number: 7, title: "Add thing" },
        expect.objectContaining({ auto: true }),
      );
      expect(review.start).not.toHaveBeenCalled();
      expect(activity.record).toHaveBeenCalledWith({
        kind: "pr-automation-started",
        summary: "auto address comments acme/app#7",
        refs: { projectId: "p1", taskId: "task_1", itemId: "acme/app#7" },
      });
    });

    it("the operator's PR outside the team does not inherit the project's team", async () => {
      prs = [mine({ authorTeams: undefined })];
      await make().tick();
      expect(address.start).not.toHaveBeenCalled();
    });

    it("does nothing when the effective autoAddressComments is off", async () => {
      configs = { p1: { autoReview: true } };
      await make().tick();
      expect(address.start).not.toHaveBeenCalled();
    });

    it.each([
      ["a PR to review", { bucket: "to-review" as const }],
      ["no unresolved threads", { unresolvedThreads: 0, awaitingThreads: 0 }],
      ["unknown unresolved threads", { unresolvedThreads: undefined, awaitingThreads: undefined }],
      ["threads I answered last (waiting on the reviewer)", { awaitingThreads: 0 }],
      ["an unknown head", { headSha: undefined }],
    ])("skips %s", async (_label, over) => {
      prs = [mine(over)];
      configs = { p1: { autoAddressComments: true } };
      await make().tick();
      expect(address.start).not.toHaveBeenCalled();
    });

    it("addresses plain comments too (no CHANGES_REQUESTED)", async () => {
      prs = [mine({ review: "none" })];
      configs = { p1: { autoAddressComments: true } };
      await make().tick();
      expect(address.start).toHaveBeenCalledTimes(1);
    });

    it.each(["pushed", "failed", "discarded"] as const)(
      "skips when an address task for the same head exists (%s)",
      async (state) => {
        tasks = [addressTask(A, state)];
        await make().tick();
        expect(address.start).not.toHaveBeenCalled();
      },
    );

    it.each(["running", "awaiting-approval"] as const)(
      "skips while any address task of the PR is %s",
      async (state) => {
        tasks = [addressTask(B, state)];
        await make().tick();
        expect(address.start).not.toHaveBeenCalled();
      },
    );

    it("a running address task whose task died no longer blocks a new head", async () => {
      tasks = [addressTask(B, "running", { status: "failed" })];
      await make().tick();
      expect(address.start).toHaveBeenCalledTimes(1);
    });

    it("does not restart on the head its own approved push created (fixedSha)", async () => {
      tasks = [addressTask(B, "pushed", {}, { fixedSha: A })];
      await make().tick();
      expect(address.start).not.toHaveBeenCalled();
    });

    it("does not restart on the head its own CI-fix push created", async () => {
      tasks = [
        addressTask(B, "discarded"),
        {
          id: "t_f",
          status: "dispatched",
          createdAt: "2026-10-24T00:00:00.000Z",
          prFixCi: { repo: "acme/app", number: 7, headSha: B, state: "pushed", fixedSha: A },
        } as ScheduledTask,
      ];
      await make().tick();
      expect(address.start).not.toHaveBeenCalled();
    });

    it("restarts when someone pushed a later head after its own push", async () => {
      const C = "c".repeat(40);
      tasks = [addressTask(B, "pushed", {}, { fixedSha: C })];
      await make().tick();
      expect(address.start).toHaveBeenCalledTimes(1);
    });

    it("starts again once the head changed", async () => {
      tasks = [addressTask(B, "pushed")];
      await make().tick();
      expect(address.start).toHaveBeenCalledTimes(1);
    });
  });

  it(`throttles to ${PR_AUTOMATION_MAX_STARTS_PER_TICK} starts per tick, in inbox order`, async () => {
    expect(PR_AUTOMATION_MAX_STARTS_PER_TICK).toBe(3);
    prs = [1, 2, 3, 4, 5].map((n) => pr({ number: n }));
    const result = await make().tick();
    expect(result).toEqual({ started: 3 });
    expect(review.start.mock.calls.map((c) => (c[0] as { number: number }).number)).toEqual([
      1, 2, 3,
    ]);
    // The first three are now in flight; the next tick starts the other two.
    tasks = [1, 2, 3].map((number) => ({
      ...reviewTask(A, "running"),
      id: `t_${number}`,
      prReview: { repo: "acme/app", number, url: "u", state: "running" as const, headSha: A },
    }));
    expect(await make().tick()).toEqual({ started: 2 });
    expect(
      review.start.mock.calls.slice(3).map((c) => (c[0] as { number: number }).number),
    ).toEqual([4, 5]);
  });

  it("m1 — no project has either toggle on → GitHub is not queried at all", async () => {
    configs = { p1: { autoReview: false }, p2: {} };
    expect(await make().tick()).toEqual({ started: 0 });
    expect(inbox.listPrs).not.toHaveBeenCalled();
  });

  it("m1 — a company override alone switches the inbox read on", async () => {
    configs = { p1: {} };
    company = { id: "co", name: "Co" };
    companyTree = { co: { autoAddressComments: true } };
    await make().tick();
    expect(inbox.listPrs).toHaveBeenCalledTimes(1);
  });

  it("autopilot off → every toggle false: GitHub is not queried even with a stored tree", async () => {
    autopilotOn = false;
    expect(await make().tick()).toEqual({ started: 0 });
    expect(inbox.listPrs).not.toHaveBeenCalled();
  });

  it("autoReview via a company override reviews only that company's project", async () => {
    configs = { p1: {}, p2: {} };
    companyByProject = { p1: { id: "co", name: "Co" }, p2: { id: "other", name: "Other" } };
    companyTree = { co: { autoReview: true } };
    prs = [pr({ projectId: "p1", number: 1 }), pr({ projectId: "p2", number: 2 })];
    expect(await make().tick()).toEqual({ started: 1 });
    expect(review.start).toHaveBeenCalledTimes(1);
    expect(review.start).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1", number: 1 }),
      expect.anything(),
    );
  });

  it("fails open per PR: one start throwing does not stop the tick", async () => {
    prs = [pr({ number: 1 }), pr({ number: 2 })];
    review.start.mockRejectedValueOnce(new Error("boom"));
    const result = await make().tick();
    expect(result).toEqual({ started: 1 });
    expect(review.start).toHaveBeenCalledTimes(2);
  });

  it("an unreadable project config skips that PR only", async () => {
    configs = { ...configs, broken: {} };
    prs = [pr({ number: 1, reviewTeams: ["acme/broken-team"] }), pr({ number: 2 })];
    const svc = make();
    const result = await svc.tick();
    expect(result).toEqual({ started: 1 });
  });

  it("listPrs rejecting → { started: 0 }, no throw", async () => {
    inbox.listPrs.mockRejectedValue(new Error("github down"));
    await expect(make().tick()).resolves.toEqual({ started: 0 });
    expect(review.start).not.toHaveBeenCalled();
  });

  it("unreadable task storage → no starts (dedupe impossible, fail closed)", async () => {
    const svc = new PrAutomationService(
      inbox as never,
      review as never,
      address as never,
      {
        list: async () => {
          throw new Error("disk");
        },
      } as never,
      { get: async (id: string) => ({ id }), list: async () => [{ id: "p1" }] } as never,
      { resolveCompany: async () => undefined } as never,
      { list: async () => [] } as never,
      {
        automationFor: () => ({
          autoImplement: false,
          autoReview: true,
          autoAddressComments: false,
        }),
      } as never,
      activity as never,
      fakeSystemConfigStore(),
      { register: () => {} } as never,
      fakeLogger as never,
    );
    await expect(svc.tick()).resolves.toEqual({ started: 0 });
    expect(review.start).not.toHaveBeenCalled();
  });

  describe("heartbeat", () => {
    it("roadmapTickMs: 0 → does not schedule", () => {
      vi.useFakeTimers();
      try {
        const svc = make({ roadmapTickMs: 0 });
        const spy = vi.spyOn(svc, "tick");
        svc.onModuleInit();
        vi.advanceTimersByTime(10 * 60_000);
        expect(spy).not.toHaveBeenCalled();
        expect(svc.watcherHealth().status).toBe("disabled");
        svc.onModuleDestroy();
      } finally {
        vi.useRealTimers();
      }
    });

    it("a positive roadmapTickMs schedules the tick", () => {
      vi.useFakeTimers();
      try {
        const svc = make({ roadmapTickMs: 60_000 });
        const spy = vi.spyOn(svc, "tick").mockResolvedValue({ started: 0 });
        svc.onModuleInit();
        vi.advanceTimersByTime(60_000);
        expect(spy).toHaveBeenCalledTimes(1);
        svc.onModuleDestroy();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("PrAutomationService — autoFixCi (Automatická oprava CI mých PRs)", () => {
  const T1 = "2026-11-12T10:00:00.000Z";
  let prs: InboxPr[];
  let tasks: ScheduledTask[];
  let ciTriage: {
    start: ReturnType<typeof vi.fn>;
    rerun: ReturnType<typeof vi.fn>;
    markFixStarted: ReturnType<typeof vi.fn>;
    park: ReturnType<typeof vi.fn>;
  };
  let fixCi: { start: ReturnType<typeof vi.fn> };
  let address: { start: ReturnType<typeof vi.fn> };

  const redMine = (over: Partial<InboxPr> = {}) =>
    mine({
      unresolvedThreads: 0,
      review: "none",
      ci: "failing",
      ciSettled: true,
      ciFailingChecks: ["test"],
      ciCompletedAt: T1,
      ...over,
    });

  const triageTask = (
    state: NonNullable<ScheduledTask["prCiTriage"]>["state"],
    over: Partial<NonNullable<ScheduledTask["prCiTriage"]>> = {},
  ): ScheduledTask =>
    ({
      id: `t_ci_${state}`,
      status: "dispatched",
      createdAt: "2026-11-12T10:05:00.000Z",
      prCiTriage: {
        repo: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        head: "feat",
        headSha: A,
        failingChecks: ["test"],
        ciCompletedAt: T1,
        state,
        ...over,
      },
    }) as ScheduledTask;

  const make = () =>
    new PrAutomationService(
      { listPrs: vi.fn(async () => ({ prs, errors: [] })) } as never,
      { start: vi.fn(), listPrFiles: vi.fn(async () => []) } as never,
      address as never,
      { list: async () => tasks } as never,
      {
        get: async (id: string) => ({ id, name: id, ciIgnoredChecks: ["Review approved"] }),
        list: async () => [{ id: "p1", name: "p1" }],
      } as never,
      { resolveCompany: async () => undefined } as never,
      { list: async () => [] } as never,
      {
        automationFor: () => ({
          autoImplement: false,
          autoReview: false,
          autoAddressComments: false,
          autoFixCi: true,
        }),
      } as never,
      { record: vi.fn(async () => undefined) } as never,
      fakeSystemConfigStore({}),
      { register: () => {} } as never,
      fakeLogger as never,
      ciTriage as never,
      fixCi as never,
    );

  beforeEach(() => {
    prs = [redMine()];
    tasks = [];
    ciTriage = {
      start: vi.fn(async () => ({ taskId: "t_tr" })),
      rerun: vi.fn(async () => "rerun"),
      markFixStarted: vi.fn(async () => undefined),
      park: vi.fn(async () => undefined),
    };
    fixCi = { start: vi.fn(async () => ({ taskId: "t_fx" })) };
    address = { start: vi.fn(async () => ({ taskId: "t_ad" })) };
  });

  it("triages my settled red PR with the project's ignored checks", async () => {
    expect(await make().tick()).toEqual({ started: 1 });
    expect(ciTriage.start).toHaveBeenCalledWith(
      expect.objectContaining({
        repo: "acme/app",
        number: 7,
        headSha: A,
        failingChecks: ["test"],
        ciCompletedAt: T1,
        ignoredChecks: ["Review approved"],
      }),
    );
  });

  it("leaves others' PRs and still-running CI alone", async () => {
    prs = [pr({ ci: "failing", ciSettled: true }), redMine({ number: 8, ciSettled: false })];
    expect(await make().tick()).toEqual({ started: 0 });
    expect(ciTriage.start).not.toHaveBeenCalled();
  });

  it("flaky verdict → rerun", async () => {
    tasks = [triageTask("triaged", { verdict: "flaky" })];
    expect(await make().tick()).toEqual({ started: 1 });
    expect(ciTriage.rerun).toHaveBeenCalledWith("t_ci_triaged");
  });

  it("code verdict → auto fix-ci, linked back to the triage", async () => {
    tasks = [triageTask("triaged", { verdict: "code" })];
    expect(await make().tick()).toEqual({ started: 1 });
    expect(fixCi.start).toHaveBeenCalledWith(
      expect.objectContaining({ repo: "acme/app", number: 7 }),
      { auto: true, triageTaskId: "t_ci_triaged", autopilotAt: expect.any(Array) },
    );
    expect(ciTriage.markFixStarted).toHaveBeenCalledWith("t_ci_triaged", "t_fx");
  });

  it("a failed triage is parked with its note, not counted as a start", async () => {
    tasks = [triageTask("failed", { note: "re-run rejected (HTTP 403)" })];
    expect(await make().tick()).toEqual({ started: 0 });
    expect(ciTriage.park).toHaveBeenCalledWith("t_ci_failed", "re-run rejected (HTTP 403)");
  });

  it("waits while address-comments is in flight on the same PR", async () => {
    tasks = [addressTask(A, "running")];
    expect(await make().tick()).toEqual({ started: 0 });
    expect(ciTriage.start).not.toHaveBeenCalled();
  });

  describe("GitLab merge requests go through the same decisions", () => {
    const glMine = (over: Partial<InboxPr> = {}) =>
      redMine({
        source: "gitlab",
        repo: "grp/sub/app",
        url: "https://gl.example.com/grp/sub/app/-/merge_requests/7",
        ...over,
      });
    const glTriageTask = (state: "triaged", verdict: "flaky" | "code"): ScheduledTask =>
      triageTask(state, {
        repo: "grp/sub/app",
        url: "https://gl.example.com/grp/sub/app/-/merge_requests/7",
        verdict,
      });

    it("triages my settled red MR with its nested repo path", async () => {
      prs = [glMine()];
      expect(await make().tick()).toEqual({ started: 1 });
      expect(ciTriage.start).toHaveBeenCalledWith(
        expect.objectContaining({
          repo: "grp/sub/app",
          number: 7,
          headSha: A,
          failingChecks: ["test"],
          ignoredChecks: ["Review approved"],
        }),
      );
    });

    it("flaky verdict → rerun, code verdict → auto fix-ci", async () => {
      prs = [glMine()];
      tasks = [glTriageTask("triaged", "flaky")];
      expect(await make().tick()).toEqual({ started: 1 });
      expect(ciTriage.rerun).toHaveBeenCalledWith("t_ci_triaged");

      tasks = [glTriageTask("triaged", "code")];
      expect(await make().tick()).toEqual({ started: 1 });
      expect(fixCi.start).toHaveBeenCalledWith(
        expect.objectContaining({ repo: "grp/sub/app", number: 7 }),
        { auto: true, triageTaskId: "t_ci_triaged", autopilotAt: expect.any(Array) },
      );
    });

    it("leaves a GitLab MR of someone else alone, like a GitHub PR", async () => {
      prs = [glMine({ bucket: "to-review", ciSettled: true })];
      expect(await make().tick()).toEqual({ started: 0 });
      expect(ciTriage.start).not.toHaveBeenCalled();
    });
  });
});
