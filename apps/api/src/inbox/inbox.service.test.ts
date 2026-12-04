import type { Integration, Project } from "@zibby/contracts";
import { Subject } from "rxjs";
import { describe, expect, it } from "vitest";
import {
  InboxService,
  blockerOf,
  ciDetails,
  ciState,
  myReviewState,
  reviewState,
  sectionOf,
} from "./inbox.service";

describe("PR classification", () => {
  it("myReviewState: your latest APPROVED/CHANGES_REQUESTED, else commented", () => {
    const me = { login: "me" };
    expect(
      myReviewState(
        [
          { user: me, state: "APPROVED" },
          { user: me, state: "COMMENTED" },
        ],
        "me",
      ),
    ).toBe("approved");
    expect(
      myReviewState(
        [
          { user: me, state: "CHANGES_REQUESTED" },
          { user: me, state: "APPROVED" },
        ],
        "me",
      ),
    ).toBe("approved");
    expect(
      myReviewState(
        [
          { user: me, state: "APPROVED" },
          { user: me, state: "DISMISSED" },
        ],
        "me",
      ),
    ).toBe("approved");
    expect(
      myReviewState(
        [
          { user: { login: "other" }, state: "APPROVED" },
          { user: me, state: "COMMENTED" },
        ],
        "me",
      ),
    ).toBe("commented");
    expect(myReviewState([{ user: me, state: "APPROVED" }], undefined)).toBe("commented");
  });

  it("sectionOf: a reviewed PR is reviewed-by-you", () => {
    expect(
      sectionOf({
        bucket: "reviewed",
        ci: "passing",
        review: "approved",
        mergeable: true,
        draft: false,
      }),
    ).toBe("reviewed-by-you");
  });

  it("reviewState: latest non-COMMENTED review per reviewer, changes-requested beats approved", () => {
    expect(reviewState([])).toBe("none");
    expect(reviewState([{ user: { login: "a" }, state: "COMMENTED" }])).toBe("none");
    expect(
      reviewState([
        { user: { login: "a" }, state: "CHANGES_REQUESTED" },
        { user: { login: "a" }, state: "COMMENTED" },
        { user: { login: "a" }, state: "APPROVED" },
      ]),
    ).toBe("approved");
    expect(
      reviewState([
        { user: { login: "a" }, state: "APPROVED" },
        { user: { login: "b" }, state: "CHANGES_REQUESTED" },
      ]),
    ).toBe("changes-requested");
    // a re-requested reviewer's old verdict no longer counts
    const approvals = [
      { user: { login: "a" }, state: "APPROVED" },
      { user: { login: "b" }, state: "APPROVED" },
    ];
    expect(reviewState(approvals.slice(0, 1), ["a"])).toBe("none");
    expect(reviewState(approvals, ["a"])).toBe("approved");
  });

  it("ciState: failing > pending > passing, none = unknown", () => {
    expect(ciState([])).toBe("unknown");
    expect(
      ciState([
        { status: "completed", conclusion: "success" },
        { status: "completed", conclusion: "skipped" },
      ]),
    ).toBe("passing");
    expect(
      ciState([
        { status: "in_progress", conclusion: null },
        { status: "completed", conclusion: "success" },
      ]),
    ).toBe("pending");
    expect(
      ciState([
        { status: "in_progress", conclusion: null },
        { status: "completed", conclusion: "timed_out" },
      ]),
    ).toBe("failing");
    expect(ciState([{ status: "completed", conclusion: "action_required" }])).toBe("unknown");
  });

  it("ciState / ciDetails leave ignored checks out", () => {
    const runs = [
      {
        name: "build",
        status: "completed",
        conclusion: "success",
        completed_at: "2026-01-01T10:00:00Z",
      },
      {
        name: "Review approved by everyone",
        status: "completed",
        conclusion: "failure",
        completed_at: "2026-01-01T11:00:00Z",
      },
    ];
    const ignored = ["review approved by everyone"];
    expect(ciState(runs)).toBe("failing");
    expect(ciState(runs, ignored)).toBe("passing");
    expect(ciState([runs[1]!], ignored)).toBe("unknown");
    expect(ciDetails(runs)).toMatchObject({
      ciSettled: true,
      ciFailingChecks: ["Review approved by everyone"],
      ciCompletedAt: "2026-01-01T11:00:00.000Z",
    });
    expect(ciDetails(runs, ignored)).toEqual({
      ciSettled: true,
      ciFailingChecks: [],
      ciFailingJobs: [],
      ciCompletedAt: "2026-01-01T10:00:00.000Z",
    });
    expect(ciDetails([runs[1]!], ignored)).toEqual({
      ciSettled: false,
      ciFailingChecks: [],
      ciFailingJobs: [],
    });
    expect(
      ciDetails([
        {
          name: "lint",
          status: "completed",
          conclusion: "failure",
          html_url: "https://x.test/j/1",
        },
        { name: "evil", status: "completed", conclusion: "timed_out", html_url: "javascript:x" },
      ]).ciFailingJobs,
    ).toEqual([
      { name: "evil", status: "timed_out" },
      { name: "lint", status: "failure", url: "https://x.test/j/1" },
    ]);
    expect(
      ciDetails([
        { name: "b", status: "completed", conclusion: "failure" },
        { name: "a", status: "completed", conclusion: "timed_out" },
        { name: "a", status: "in_progress", conclusion: null },
      ]),
    ).toMatchObject({ ciSettled: false, ciFailingChecks: ["a", "b"] });
  });

  it("blockerOf: ci > changes requested > conflict > ready > awaiting", () => {
    expect(blockerOf({ ci: "failing", review: "changes-requested", mergeable: false })).toBe(
      "ci-failing",
    );
    expect(blockerOf({ ci: "passing", review: "changes-requested", mergeable: false })).toBe(
      "changes-requested",
    );
    expect(blockerOf({ ci: "passing", review: "approved", mergeable: false })).toBe(
      "merge-conflict",
    );
    expect(blockerOf({ ci: "passing", review: "approved", mergeable: null })).toBe(
      "ready-to-merge",
    );
    expect(blockerOf({ ci: "pending", review: "approved", mergeable: true })).toBe(
      "awaiting-review",
    );
  });
});

describe("sectionOf", () => {
  const mine = {
    bucket: "mine" as const,
    ci: "passing" as const,
    review: "approved" as const,
    mergeable: true as boolean | null,
    draft: false,
  };

  it("review requests: direct vs team only", () => {
    expect(sectionOf({ ...mine, bucket: "to-review", reviewReason: "direct" })).toBe(
      "needs-your-review",
    );
    expect(sectionOf({ ...mine, bucket: "to-review", reviewReason: "team" })).toBe(
      "needs-team-review",
    );
  });

  it("mine: ready only when approved + passing + not conflicting + not draft", () => {
    expect(sectionOf(mine)).toBe("ready-to-merge");
    expect(sectionOf({ ...mine, mergeable: null })).toBe("ready-to-merge");
    expect(sectionOf({ ...mine, draft: true })).toBe("needs-action");
    expect(sectionOf({ ...mine, ci: "failing" })).toBe("needs-action");
    expect(sectionOf({ ...mine, review: "changes-requested" })).toBe("needs-action");
    expect(sectionOf({ ...mine, mergeable: false })).toBe("needs-action");
    expect(sectionOf({ ...mine, ci: "pending" })).toBe("waiting");
    expect(sectionOf({ ...mine, review: "none" })).toBe("waiting");
    expect(sectionOf({ ...mine, ci: "unknown" })).toBe("ready-to-merge"); // repo without CI
  });
});

describe("InboxService.listPrs", () => {
  const project: Project = {
    id: "acme",
    name: "Acme",
    path: "~/acme",
    companyId: "co",
    teamId: "tm",
    gitRemote: "git@github.com:Acme/app.git",
  };
  const github = {
    id: "gh",
    config: { kind: "github", username: "me" },
  } as unknown as Integration;

  function build(
    tasks: unknown[] = [],
    opts: {
      changesRequested?: boolean;
      graphqlThreads?: unknown[];
      graphqlComments?: unknown[];
      graphqlStatus?: number;
      reviewDecision?: string | null;
      graphqlBody?: unknown;
      headSha?: string;
      myApproval?: boolean;
      reviewed?: boolean;
      reviewedNumbers?: number[];
      reviewedStatus?: number;
      userStatus?: number;
      teams?: { slug?: string }[];
      userTeamsStatus?: number;
      /** Extra team-review searches keyed by team (`shoptet/x`): HTTP status and/or hit numbers. */
      teamSearches?: Record<string, { status?: number; numbers?: number[] }>;
      /** Open PRs no search returns, by number: their base branch and draft flag. */
      stack?: Record<number, { base: string; draft: boolean }>;
      /** While `on`, every pull read answers GitHub's rate-limit 403. */
      limit?: { on: boolean };
    } = {},
  ) {
    const calls: string[] = [];
    const searches: string[] = [];
    const gqlInits: (RequestInit | undefined)[] = [];
    const graphqlThreads = opts.graphqlThreads ?? [{ isResolved: true }, { isResolved: false }];
    const merged: (() => void)[] = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const u = new URL(String(url));
      calls.push(u.pathname);
      if (u.pathname === "/graphql") {
        calls.push("graphql");
        gqlInits.push(init);
        return json(
          opts.graphqlBody ?? {
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: { nodes: graphqlThreads },
                  comments: { nodes: opts.graphqlComments ?? [] },
                  reviewDecision: opts.reviewDecision,
                },
              },
            },
          },
          opts.graphqlStatus ?? 200,
        );
      }
      const q = u.searchParams.get("q") ?? "";
      if (q) searches.push(q);
      if (u.pathname === "/user/teams") {
        if (opts.userTeamsStatus) return json({}, opts.userTeamsStatus);
        return json([
          { slug: "core", organization: { login: "acme" } },
          { slug: "other", organization: { login: "elsewhere" } },
        ]);
      }
      if (u.pathname === "/user") {
        return json({ login: "me" }, opts.userStatus ?? 200);
      }
      if (u.pathname === "/users/alice") return json({ name: "Alice Novak" });
      if (u.pathname === "/orgs/acme/teams/devrel-team/members")
        return json([{ login: "Alice" }, { login: "carol" }]);
      if (u.pathname === "/search/issues") {
        if (q.includes("reviewed-by:@me") && opts.reviewedStatus)
          return json({}, opts.reviewedStatus);
        if (q.includes("reviewed-by:@me") && opts.reviewedNumbers)
          return json({ items: opts.reviewedNumbers.map((number) => ({ number })) });
        if (q.includes("reviewed-by:@me"))
          return json({ items: opts.reviewed ? [{ number: 7 }, { number: 8 }] : [] });
        if (q.includes("author:@me")) return json({ items: [{ number: 3 }] });
        if (q.includes("user-review-requested:@me"))
          return json({
            items: [{ number: 1 }, { number: 3 }, ...(opts.reviewed ? [{ number: 8 }] : [])],
          });
        if (q.includes("team-review-requested:acme/core"))
          return json({ items: [{ number: 1 }, { number: 2 }] });
        for (const [team, r] of Object.entries(opts.teamSearches ?? {})) {
          if (q.includes(`team-review-requested:${team}`))
            return json(
              r.status ? {} : { items: (r.numbers ?? []).map((number) => ({ number })) },
              r.status,
            );
        }
        throw new Error(`unexpected search ${q}`);
      }
      if (u.pathname === "/repos/acme/app/pulls") {
        const base = u.searchParams.get("base");
        return json(
          Object.entries(opts.stack ?? {})
            .filter(([, s]) => s.base === base)
            .map(([n, s]) => ({ number: Number(n), draft: s.draft })),
        );
      }
      const pull = u.pathname.match(/^\/repos\/acme\/app\/pulls\/(\d+)$/);
      if (pull && opts.limit?.on)
        return new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
      if (pull) {
        const n = Number(pull[1]);
        const stacked = opts.stack?.[n];
        return json({
          number: n,
          title: `PR ${n}`,
          body:
            n === 1
              ? "## What\n\nFixes it."
              : n === 2
                ? "   "
                : `${"x".repeat(19_999)}\u{1F600}tail`,
          html_url: `https://github.com/Acme/app/pull/${n}`,
          draft: n === 3 || stacked?.draft === true,
          mergeable: n === 2 ? false : true,
          mergeable_state: n === 3 ? "behind" : "clean",
          created_at: "2026-10-01T10:00:00Z",
          user: { login: n === 3 ? "me" : "alice", avatar_url: "https://avatars.example/u/1" },
          head: {
            sha: opts.headSha ?? `sha${n}`,
            ref: `feat-${n}`,
            // #2 comes from a fork: its head branch must not take part in stacking.
            repo: { full_name: n === 2 ? "someone/app" : "acme/APP" },
          },
          base: { ref: stacked?.base ?? (n === 3 ? "feat-1" : "main") },
        });
      }
      if (u.pathname.endsWith("/reviews")) {
        if (u.pathname.includes("/pulls/7/"))
          return json([{ user: { login: "me" }, state: "CHANGES_REQUESTED" }]);
        if (u.pathname.includes("/pulls/1/") && opts.myApproval)
          return json([{ user: { login: "me" }, state: "APPROVED", commit_id: "a".repeat(40) }]);
        return json(
          u.pathname.includes("/pulls/3/")
            ? [
                {
                  user: { login: "bob" },
                  state: opts.changesRequested ? "CHANGES_REQUESTED" : "APPROVED",
                },
              ]
            : [],
        );
      }
      if (u.pathname.includes("/check-runs")) {
        return json({
          check_runs: u.pathname.includes("sha1")
            ? [{ status: "completed", conclusion: "failure" }]
            : [{ status: "completed", conclusion: "success" }],
        });
      }
      throw new Error(`unhandled ${u.pathname}`);
    }) as unknown as typeof fetch;

    const activity = new Subject<{ kind: string }>();
    const service = new InboxService(
      { list: async () => [project] } as never,
      { resolveIntegrations: async () => [github] } as never,
      { read: async () => ({ token: "tok" }) } as never,
      { dropCache: () => undefined } as never,
      {} as never,
      { list: async () => tasks } as never,
      {
        onPrChanged: (fn: () => void) => {
          merged.push(fn);
        },
      } as never,
      { stream: () => activity.asObservable() } as never,
      { list: async () => opts.teams ?? [] } as never,
      fetchImpl,
    );
    return { service, calls, searches, gqlInits, merged, activity };
  }

  it("a rate-limited repo keeps its last good PRs and reports the limit", async () => {
    const limit = { on: false };
    const { service } = build([], { limit });
    const good = (await service.listPrs()).prs.map((p) => p.number);
    expect(good.length).toBeGreaterThan(0);

    limit.on = true;
    const limited = await service.listPrs(true);
    expect(limited.prs.map((p) => p.number)).toEqual(good);
    expect(limited.errors).toContainEqual(
      expect.objectContaining({ message: "acme/app: github rate limited (HTTP 403)" }),
    );
  });

  it("keeps a PR you reviewed as reviewed-by-you; a direct request still wins", async () => {
    const { service } = build([], { reviewed: true });
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[7]).toMatchObject({
      bucket: "reviewed",
      myReview: "changes-requested",
      section: "reviewed-by-you",
    });
    expect(byNumber[8]).toMatchObject({ bucket: "to-review", reviewReason: "direct" });
    expect(byNumber[8]?.myReview).toBeUndefined();
  });

  it("a review request you already gave a verdict on carries it with its commit, plus author name + avatar", async () => {
    const { service } = build([], { myApproval: true });
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[1]).toMatchObject({
      bucket: "to-review",
      myReview: "approved",
      myReviewSha: "a".repeat(40),
      authorName: "Alice Novak",
      authorAvatarUrl: "https://avatars.example/u/1",
    });
    expect(byNumber[2]?.myReview).toBeUndefined();
    expect(byNumber[3]?.myReview).toBeUndefined(); // never on my own PR
    expect(byNumber[3]?.authorName).toBeUndefined(); // the profile read failed: login only
  });

  // todo-19 — GitHub requests no review on a draft, so a colleague's draft matches no search.
  it("lists a colleague's draft stacked on a listed PR, deeper stacks too, as a draft", async () => {
    const { service } = build([], {
      stack: {
        20: { base: "feat-1", draft: true },
        21: { base: "feat-1", draft: false },
        22: { base: "feat-20", draft: true },
      },
    });
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[20]).toMatchObject({ draft: true, bucket: "reviewed", baseRef: "feat-1" });
    expect(byNumber[20]?.myReview).toBeUndefined(); // no "commented" verdict made up
    expect(byNumber[22]).toMatchObject({ draft: true, baseRef: "feat-20" });
    expect(byNumber[21]).toBeUndefined(); // a ready PR gets its review requests: not followed
    expect(byNumber[3]).toMatchObject({ bucket: "mine" }); // a listed PR keeps its bucket
  });

  describe("configured team slugs", () => {
    const teamSearches = (searches: string[]) =>
      searches.filter((q) => q.includes("team-review-requested:"));

    it("searches a configured slug the user is not a member of (no /user/teams access)", async () => {
      const { service, searches } = build([], {
        teams: [{ slug: "devrel-team" }],
        userTeamsStatus: 403,
        teamSearches: { "acme/devrel-team": { numbers: [5] } },
      });
      const pr = (await service.listPrs()).prs.find((p) => p.number === 5);
      expect(pr).toMatchObject({
        bucket: "to-review",
        reviewReason: "team",
        reviewTeam: "acme/devrel-team",
      });
      expect(teamSearches(searches)).toHaveLength(1);
    });

    it("keeps every team whose search returned the PR in reviewTeams", async () => {
      const { service } = build([], {
        teams: [{ slug: "devrel-team" }],
        teamSearches: { "acme/devrel-team": { numbers: [1, 2] } },
      });
      const prs = (await service.listPrs()).prs;
      const two = prs.find((p) => p.number === 2);
      expect(two?.reviewTeam).toBe("acme/core");
      expect(two?.reviewTeams).toEqual(["acme/core", "acme/devrel-team"]);
      // direct bucket still wins, but the teams are kept
      const one = prs.find((p) => p.number === 1);
      expect(one).toMatchObject({ reviewReason: "direct" });
      expect(one?.reviewTeam).toBeUndefined();
      expect(one?.reviewTeams).toEqual(["acme/core", "acme/devrel-team"]);
    });

    it("tags PRs authored by a configured team's member with authorTeams", async () => {
      const { service } = build([], { teams: [{ slug: "devrel-team" }] });
      const prs = (await service.listPrs()).prs;
      expect(prs.find((p) => p.number === 1)?.authorTeams).toEqual(["acme/devrel-team"]); // alice
      expect(prs.find((p) => p.number === 3)?.authorTeams).toBeUndefined(); // me, not a member
    });

    it("searches a team once when it is both a membership and a configured slug", async () => {
      const { service, searches } = build([], { teams: [{ slug: "Core" }] });
      await service.listPrs();
      expect(teamSearches(searches)).toHaveLength(1);
      expect(teamSearches(searches)[0]).toContain("team-review-requested:acme/core");
    });

    it("a configured slug GitHub rejects (422) drops only that search", async () => {
      const { service } = build([], {
        teams: [{ slug: "nope" }],
        teamSearches: { "acme/nope": { status: 422 } },
      });
      const { prs, errors } = await service.listPrs();
      expect(prs.map((p) => p.number).sort()).toEqual([1, 2, 3]);
      expect(errors).toEqual([]);
    });

    it("a team search failing with 429 keeps the repo's PRs and adds one error note", async () => {
      const { service } = build([], {
        teams: [{ slug: "busy" }],
        teamSearches: { "acme/busy": { status: 429 } },
      });
      const { prs, errors } = await service.listPrs();
      expect(prs.map((p) => p.number).sort()).toEqual([1, 2, 3]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ projectId: "acme", source: "github" });
      expect(errors[0]?.message).toContain("acme/busy");
      expect(errors[0]?.message).toContain("429");
    });

    it("does not search a slug qualified for another org", async () => {
      const { service, searches } = build([], { teams: [{ slug: "other-org/x" }] });
      await service.listPrs();
      expect(teamSearches(searches).some((q) => q.includes("other-org/x"))).toBe(false);
    });
  });

  it("a failing reviewed-by search drops only those PRs", async () => {
    const { service } = build([], { reviewedStatus: 500 });
    const numbers = (await service.listPrs()).prs.map((p) => p.number).sort();
    expect(numbers).toEqual([1, 2, 3]);
  });

  it("a PR in both the team and reviewed-by searches stays a team review", async () => {
    const { service } = build([], { reviewedNumbers: [2] });
    const pr = (await service.listPrs()).prs.find((p) => p.number === 2);
    expect(pr).toMatchObject({
      bucket: "to-review",
      reviewReason: "team",
      reviewTeam: "acme/core",
    });
    expect(pr?.myReview).toBeUndefined();
  });

  it("without a viewer login a reviewed PR reads commented", async () => {
    const { service } = build([], { reviewed: true, userStatus: 500 });
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[7]).toMatchObject({ bucket: "reviewed", myReview: "commented" });
  });

  it("an inbox-refresh activity kind clears the 30 s cache; other kinds don't", async () => {
    const { service, calls, activity } = build();
    service.onModuleInit();
    await service.listPrs();
    const before = calls.length;
    activity.next({ kind: "task-created" });
    await service.listPrs();
    expect(calls.length).toBe(before);
    activity.next({ kind: "task-outcome" });
    await service.listPrs();
    expect(calls.length).toBeGreaterThan(before);
  });

  it("attaches the latest rebase per PR; a dead running rebase reads failed", async () => {
    const rebase = (number: number, state: string) => ({
      repo: "acme/app",
      number,
      url: "u",
      head: "feat",
      base: "main",
      headSha: "s",
      conflictAtStart: false,
      state,
    });
    const { service } = build([
      {
        id: "r1",
        createdAt: "2026-10-01T00:00:00Z",
        status: "dispatched",
        prRebase: rebase(3, "pushed"),
      },
      {
        id: "r2",
        createdAt: "2026-10-02T00:00:00Z",
        status: "dispatched",
        prRebase: rebase(3, "awaiting-approval"),
      },
      {
        id: "r3",
        createdAt: "2026-10-02T00:00:00Z",
        status: "cancelled",
        prRebase: rebase(2, "running"),
      },
      {
        id: "r4",
        createdAt: "2026-10-02T00:00:00Z",
        status: "dispatched",
        outcome: { status: "error" },
        prRebase: rebase(1, "running"),
      },
      {
        // The push claim: the run finished fine, the approval runner is pushing.
        id: "r5",
        createdAt: "2026-10-03T00:00:00Z",
        status: "done",
        outcome: { status: "done" },
        prRebase: rebase(3, "running"),
      },
    ]);
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[3]?.rebase).toEqual({ taskId: "r5", state: "running" });
    expect(byNumber[2]?.rebase).toEqual({ taskId: "r3", state: "failed" });
    expect(byNumber[1]?.rebase).toEqual({ taskId: "r4", state: "failed" });
    expect(byNumber[3]?.codeReview).toBeUndefined();
  });

  it("attaches the latest address-comments task per PR; a dead running one reads failed", async () => {
    const fix = (number: number, state: string) => ({
      repo: "acme/app",
      number,
      url: "u",
      head: "feat",
      base: "main",
      headSha: "s",
      state,
    });
    const { service } = build([
      {
        id: "a1",
        createdAt: "2026-10-02T00:00:00Z",
        status: "dispatched",
        prAddressComments: fix(3, "running"),
      },
      {
        id: "a2",
        createdAt: "2026-10-02T00:00:00Z",
        status: "failed",
        prAddressComments: fix(2, "running"),
      },
    ]);
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[3]?.addressComments).toEqual({ taskId: "a1", state: "running" });
    expect(byNumber[2]?.addressComments).toEqual({ taskId: "a2", state: "failed" });
    expect(byNumber[3]?.rebase).toBeUndefined();
  });

  it("listPrs carries the latest fix-ci task per PR; a dead running one reads failed", async () => {
    const fix = (number: number, state: string) => ({
      repo: "acme/app",
      number,
      url: "u",
      head: "feat",
      base: "main",
      headSha: "s",
      state,
    });
    const { service } = build([
      {
        id: "c1",
        createdAt: "2026-10-02T00:00:00Z",
        status: "dispatched",
        prFixCi: fix(3, "running"),
      },
      {
        id: "c2",
        createdAt: "2026-10-02T00:00:00Z",
        status: "failed",
        prFixCi: fix(2, "running"),
      },
      {
        id: "c3",
        createdAt: "2026-10-02T00:00:00Z",
        status: "done",
        prFixCi: { ...fix(1, "pushed"), finishedAt: "2026-10-02T01:00:00Z" },
      },
    ]);
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[3]?.fixCi).toEqual({ taskId: "c1", state: "running" });
    expect(byNumber[2]?.fixCi).toEqual({ taskId: "c2", state: "failed" });
    expect(byNumber[1]?.fixCi).toEqual({
      taskId: "c3",
      state: "pushed",
      finishedAt: "2026-10-02T01:00:00Z",
    });
  });

  it("buckets direct / team / mine PRs and derives ci, review and blocker", async () => {
    const { service, calls } = build();
    const result = await service.listPrs();
    expect(result.errors).toEqual([]);
    const byNumber = Object.fromEntries(result.prs.map((p) => [p.number, p]));
    expect(byNumber[3]?.behind).toBe(true);
    expect(byNumber[1]?.behind).toBeUndefined();
    // todo-13 — head/base refs for stacking; repo match is case-insensitive, forks get no head.
    expect(byNumber[1]).toMatchObject({ headRef: "feat-1", baseRef: "main" });
    expect(byNumber[3]).toMatchObject({ headRef: "feat-3", baseRef: "feat-1" });
    expect(byNumber[2]?.headRef).toBeUndefined();
    expect(byNumber[2]?.baseRef).toBe("main");
    // todo-15 — the description; a blank / null body is omitted.
    expect(byNumber[1]?.body).toBe("## What\n\nFixes it.");
    expect(byNumber[2]?.body).toBeUndefined();
    expect(byNumber[1]?.descriptionTruncated).toBeUndefined();
    // a huge description is capped at 20k chars without splitting a surrogate pair.
    expect(byNumber[3]?.body).toBe("x".repeat(19_999));
    expect(byNumber[3]?.descriptionTruncated).toBe(true);
    // #1 is both direct and team -> direct wins.
    expect(byNumber[1]).toMatchObject({
      bucket: "to-review",
      reviewReason: "direct",
      ci: "failing",
      blocker: "ci-failing",
      section: "needs-your-review",
      author: "alice",
      projectId: "acme",
      companyId: "co",
      teamId: "tm",
    });
    expect(byNumber[1]?.reviewTeam).toBeUndefined();
    expect(byNumber[2]).toMatchObject({
      bucket: "to-review",
      reviewReason: "team",
      reviewTeam: "acme/core",
      ci: "passing",
      mergeable: false,
      blocker: "merge-conflict",
      section: "needs-team-review",
    });
    // #3 is mine AND review-requested -> mine, never "to review".
    expect(byNumber[3]).toMatchObject({
      bucket: "mine",
      draft: true,
      review: "approved",
      ci: "passing",
      blocker: "ready-to-merge",
      section: "needs-action", // draft
      createdAt: "2026-10-01T10:00:00.000Z",
    });
    expect(byNumber[3]?.reviewReason).toBeUndefined();
    expect(result.prs).toHaveLength(3);

    // Second call within 30 s is served from the cache.
    const before = calls.length;
    await service.listPrs();
    expect(calls.length).toBe(before);
  });

  it("todo-16 — headSha comes from the pull fetch, only when it is 40-hex", async () => {
    const C = "c".repeat(40);
    const withSha = Object.fromEntries(
      (await build([], { headSha: C }).service.listPrs()).prs.map((p) => [p.number, p]),
    );
    expect(withSha[1]?.headSha).toBe(C);
    expect(withSha[3]?.headSha).toBe(C);
    const bad = (await build().service.listPrs()).prs;
    expect(bad.every((p) => p.headSha === undefined)).toBe(true);
  });

  it("todo-16 — an auto-started review / address-comments task carries `auto` onto the chip", async () => {
    const { service } = build([
      {
        id: "r1",
        createdAt: "2026-10-02T00:00:00Z",
        status: "dispatched",
        prReview: { repo: "acme/app", number: 1, url: "u", state: "running", auto: true },
      },
      {
        id: "r2",
        createdAt: "2026-10-02T00:00:00Z",
        status: "dispatched",
        prReview: { repo: "acme/app", number: 2, url: "u", state: "running" },
      },
      {
        id: "a1",
        createdAt: "2026-10-02T00:00:00Z",
        status: "dispatched",
        prAddressComments: {
          repo: "acme/app",
          number: 3,
          url: "u",
          head: "feat",
          base: "main",
          headSha: "s",
          state: "awaiting-approval",
          auto: true,
        },
      },
    ]);
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[1]?.codeReview).toEqual({ taskId: "r1", state: "running", auto: true });
    expect(byNumber[2]?.codeReview).toEqual({ taskId: "r2", state: "running" });
    expect(byNumber[3]?.addressComments).toEqual({
      taskId: "a1",
      state: "awaiting-approval",
      auto: true,
    });
  });

  it("a merge clears the 30 s cache", async () => {
    const { service, calls, merged } = build();
    service.onModuleInit();
    await service.listPrs();
    const before = calls.length;
    for (const fn of merged) fn();
    await service.listPrs();
    expect(calls.length).toBeGreaterThan(before);
  });

  it("attaches the latest code review per PR; a dead running review reads failed", async () => {
    const task = (id: string, createdAt: string, extra: object) => ({
      id,
      createdAt,
      status: "dispatched",
      ...extra,
    });
    const { service } = build([
      task("t1", "2026-10-01T00:00:00Z", {
        prReview: { repo: "Acme/app", number: 1, url: "u", state: "posted" },
      }),
      task("t2", "2026-10-02T00:00:00Z", {
        prReview: { repo: "acme/app", number: 1, url: "u", state: "awaiting-approval" },
      }),
      task("t3", "2026-10-02T00:00:00Z", {
        outcome: { status: "error", summary: "", finishedAt: "2026-10-02T00:00:00Z" },
        prReview: { repo: "Acme/app", number: 2, url: "u", state: "running" },
      }),
      task("t4", "2026-10-02T00:00:00Z", {}),
    ]);
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(byNumber[1]?.codeReview).toEqual({ taskId: "t2", state: "awaiting-approval" });
    expect(byNumber[2]?.codeReview).toEqual({ taskId: "t3", state: "failed" });
    expect(byNumber[3]?.codeReview).toBeUndefined();
    // Every run of the PR, newest first.
    expect(byNumber[1]?.runs?.map((r) => [r.taskId, r.kind, r.state])).toEqual([
      ["t2", "review", "awaiting-approval"],
      ["t1", "review", "posted"],
    ]);
    expect(byNumber[2]?.runs?.[0]).toMatchObject({ taskId: "t3", state: "failed" });
    expect(byNumber[3]?.runs).toBeUndefined();
  });

  it("counts unresolved review threads only on my PRs", async () => {
    const { service, calls, gqlInits } = build([], { changesRequested: true });
    const byNumber = Object.fromEntries((await service.listPrs()).prs.map((p) => [p.number, p]));
    expect(calls.filter((c) => c === "graphql")).toHaveLength(1);
    const init = gqlInits[0];
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body)).variables).toEqual({ owner: "acme", name: "app", n: 3 });
    expect(byNumber[3]?.unresolvedThreads).toBe(1);
    expect(byNumber[1]?.unresolvedThreads).toBeUndefined();
    expect(byNumber[2]?.unresolvedThreads).toBeUndefined();
  });

  it("a thread I answered last does not wait on me (awaitingThreads)", async () => {
    const by = (login: string) => ({ nodes: [{ author: { login } }] });
    const { service } = build([], {
      changesRequested: true,
      graphqlThreads: [
        { isResolved: false, comments: by("Me") },
        { isResolved: false, comments: by("bob") },
        { isResolved: true, comments: by("bob") },
      ],
    });
    const pr3 = (await service.listPrs()).prs.find((p) => p.number === 3);
    expect(pr3?.unresolvedThreads).toBe(2);
    expect(pr3?.awaitingThreads).toBe(1);
  });

  it("counts conversation comments awaiting me separately from threads (awaitingComments)", async () => {
    const c = (login: string, createdAt: string, extra: object = {}) => ({
      author: { login, __typename: "User" },
      createdAt,
      ...extra,
    });
    const { service } = build([], {
      changesRequested: true,
      graphqlComments: [
        c("bob", "2026-10-01T00:00:00Z"), // before my reply
        c("Me", "2026-10-02T00:00:00Z"),
        c("bob", "2026-10-03T00:00:00Z"),
        c("ci", "2026-10-03T00:00:00Z", { author: { login: "ci", __typename: "Bot" } }),
      ],
    });
    const pr3 = (await service.listPrs()).prs.find((p) => p.number === 3);
    expect(pr3?.awaitingComments).toBe(1);
    expect(pr3?.awaitingThreads).toBe(1);
  });

  it("0 unresolved threads -> unresolvedThreads 0", async () => {
    const { service } = build([], {
      changesRequested: true,
      graphqlThreads: [{ isResolved: true }],
    });
    const pr3 = (await service.listPrs()).prs.find((p) => p.number === 3);
    expect(pr3?.unresolvedThreads).toBe(0);
  });

  it("a failed thread read omits unresolvedThreads and keeps the PR", async () => {
    const { service, calls } = build([], { changesRequested: true, graphqlStatus: 502 });
    const pr3 = (await service.listPrs()).prs.find((p) => p.number === 3);
    expect(calls.filter((c) => c === "graphql")).toHaveLength(1);
    expect(pr3).toBeDefined();
    expect(pr3?.unresolvedThreads).toBeUndefined();
  });

  it.each([
    ["graphql errors", { errors: [{ message: "x" }] }],
    ["a null pullRequest", { data: { repository: { pullRequest: null } } }],
  ])("200 with %s omits unresolvedThreads and keeps the PR", async (_n, graphqlBody) => {
    const { service } = build([], { changesRequested: true, graphqlBody });
    const pr3 = (await service.listPrs()).prs.find((p) => p.number === 3);
    expect(pr3).toBeDefined();
    expect(pr3?.unresolvedThreads).toBeUndefined();
  });

  it("reads threads on my PR even without changes-requested (comment-only reviews)", async () => {
    const { service, calls } = build();
    const pr3 = (await service.listPrs()).prs.find((p) => p.number === 3);
    // threads read + the reviewDecision check of the approved PR
    expect(calls.filter((c) => c === "graphql")).toHaveLength(2);
    expect(pr3?.review).toBe("approved");
    expect(pr3?.unresolvedThreads).toBe(1);
  });

  it("an approval stays unless GitHub's reviewDecision is REVIEW_REQUIRED", async () => {
    const required = build([], { reviewDecision: "REVIEW_REQUIRED" });
    const blocked = (await required.service.listPrs()).prs.find((p) => p.number === 3);
    expect(blocked?.review).toBe("none");
    const approved = build([], { reviewDecision: "APPROVED" });
    expect((await approved.service.listPrs()).prs.find((p) => p.number === 3)?.review).toBe(
      "approved",
    );
  });
});
