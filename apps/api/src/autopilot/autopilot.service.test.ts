import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Approval, AutopilotAutomation, AutopilotMode } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalsService } from "../approvals/approvals.service";
import {
  AUTOMATION_RAISE_MAX_PLACES,
  AutopilotService,
  automationRaises,
  autopilotCoversApproval,
} from "./autopilot.service";

type Covered = Pick<Approval, "kind" | "action" | "suggestedReviewEvent">;

describe("autopilotCoversApproval — the approval allowlist", () => {
  it.each<[Covered, string | undefined, boolean]>([
    [{ kind: "pr-review", action: "github.pr.review" }, undefined, true],
    [
      { kind: "workflow-gate", action: "stage-approval", suggestedReviewEvent: "APPROVE" },
      undefined,
      true,
    ],
    [{ kind: "workflow-gate", action: "stage-approval" }, undefined, false],
    [{ kind: "workflow-gate", action: "spend-past-cap" }, undefined, false],
    [{ kind: "pr-address-comments", action: "github.pr.comment" }, undefined, true],
    [{ kind: "pr-address-comments", action: "git.push" }, "zibby/run-1-x", true],
    [{ kind: "pr-address-comments", action: "git.push" }, "feature/x", false],
    [{ kind: "pr-fix-ci", action: "git.push" }, "zibby/run-1-x", true],
    [{ kind: "pr-fix-ci", action: "git.push" }, "main", false],
    [{ kind: "pr-fix-ci", action: "git.push" }, "feature/mine", false],
    [{ kind: "channel", action: "channel-reply" }, undefined, true],
    [{ kind: "pr-rebase", action: "git.force_push" }, "zibby/run-1-x", false],
    [{ kind: "workflow-output", action: "pr.open" }, undefined, false],
    [{ kind: "task", action: "spend-past-cap" }, undefined, false],
    [{ kind: "jira-issue", action: "jira.create" }, undefined, false],
    [{ kind: "comms-graduation", action: "graduate" }, undefined, false],
    // Goal decisions and messages answer to autoDecideGoals and the goal ceiling, never the allowlist.
    [{ kind: "goal-decision", action: "goal.decide" }, undefined, false],
    [{ kind: "goal-message", action: "message.send" }, undefined, false],
  ])("%o on %s → %s", (approval, head, expected) => {
    expect(autopilotCoversApproval(approval, head)).toBe(expected);
  });

  it("covers a push onto any head of the operator's own PR", () => {
    expect(
      autopilotCoversApproval({ kind: "pr-fix-ci", action: "git.push" }, "feature/mine", true),
    ).toBe(true);
    expect(
      autopilotCoversApproval({ kind: "pr-address-comments", action: "git.push" }, "fix/x", true),
    ).toBe(true);
    expect(
      autopilotCoversApproval({ kind: "pr-fix-ci", action: "git.push" }, undefined, true),
    ).toBe(false);
    expect(
      autopilotCoversApproval({ kind: "pr-rebase", action: "git.force_push" }, "fix/x", true),
    ).toBe(false);
  });
});
type Cells = NonNullable<AutopilotAutomation["companies"][string]>;

const treeOf = (
  companies: AutopilotAutomation["companies"] = {},
  teams: AutopilotAutomation["teams"] = {},
  projects: AutopilotAutomation["projects"] = {},
): AutopilotAutomation => ({ companies, teams, projects });

/** A company cell that makes the table non-empty so team/project exceptions are exercised. */
const LIVE: Cells = { autoImplement: "semi" };
const CO = { co: LIVE };

describe("automationRaises", () => {
  it("raising a cell (manual < semi < auto) anywhere raises; lowering and no-ops do not", () => {
    const base = treeOf({ co: { autoReview: "semi" } });
    expect(automationRaises(undefined, treeOf())).toBe(false);
    expect(automationRaises(undefined, base)).toBe(true);
    expect(automationRaises(base, treeOf({ co: { autoReview: "auto" } }))).toBe(true);
    expect(automationRaises(base, treeOf({ co: { autoReview: "manual" } }))).toBe(false);
    expect(automationRaises(base, base)).toBe(false);
    expect(
      automationRaises(
        treeOf({ co: { autoReview: "auto" } }),
        treeOf({ co: { autoReview: "semi" } }),
      ),
    ).toBe(false);
  });

  it("a team override that raises over its company raises; one that lowers does not", () => {
    expect(automationRaises(treeOf(CO), treeOf(CO, { t: { autoFixCi: "semi" } }))).toBe(true);
    expect(
      automationRaises(
        treeOf({ co: { autoReview: "auto" } }, { t: { autoReview: "auto" } }),
        treeOf({ co: { autoReview: "auto" } }, { t: { autoReview: "manual" } }),
      ),
    ).toBe(false);
  });

  it("removing a team's manual override re-exposes the company's auto at (co, t): a raise", () => {
    const co = { co: { autoReview: "auto" as const } };
    expect(automationRaises(treeOf(co, { t: { autoReview: "manual" } }), treeOf(co))).toBe(true);
  });

  it("a project cell raises on its own and under any company or team", () => {
    expect(automationRaises(treeOf(CO), treeOf(CO, {}, { p: { autoReview: "semi" } }))).toBe(true);
    expect(automationRaises(treeOf(), treeOf({}, {}, { p: { autoDecideGoals: "semi" } }))).toBe(
      true,
    );
    expect(
      automationRaises(
        treeOf(CO, {}, { p: { autoReview: "semi" } }),
        treeOf(CO, {}, { p: { autoReview: "auto" } }),
      ),
    ).toBe(true);
  });

  it("removing a project's manual override re-exposes a team/company auto: a raise", () => {
    const company = { co: { autoReview: "auto" as const } };
    const team = { t: { autoFixCi: "auto" as const } };
    expect(
      automationRaises(treeOf(company, {}, { p: { autoReview: "manual" } }), treeOf(company)),
    ).toBe(true);
    expect(
      automationRaises(treeOf({}, team, { p: { autoFixCi: "manual" } }), treeOf({}, team)),
    ).toBe(true);
  });

  it("lowering or keeping a project cell is not a raise", () => {
    const up = treeOf(CO, {}, { p: { autoReview: "auto" } });
    expect(automationRaises(up, treeOf(CO, {}, { p: { autoReview: "semi" } }))).toBe(false);
    expect(automationRaises(up, treeOf(CO))).toBe(false);
    expect(automationRaises(up, up)).toBe(false);
  });

  it("a tree too big to enumerate fails closed: it counts as a raise", () => {
    const many = (n: number, prefix: string) =>
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => [`${prefix}${i}`, { autoReview: "manual" as const }]),
      );
    const huge = treeOf(many(30, "c"), many(30, "t"), many(30, "p"));
    expect(30 ** 3).toBeGreaterThan(AUTOMATION_RAISE_MAX_PLACES);
    expect(automationRaises(huge, huge)).toBe(true);
    const small = treeOf(many(10, "c"), many(10, "t"), many(10, "p"));
    expect(automationRaises(small, small)).toBe(false);
  });
});

describe("AutopilotService", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "autopilot-svc-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const boot = async () => {
    const svc = new AutopilotService(dir);
    await svc.onModuleInit();
    return svc;
  };
  /** Mode `auto` plus a table: the dashboard's "Automat" with these cells. */
  const run = async (
    svc: AutopilotService,
    automation: AutopilotAutomation,
    mode: AutopilotMode = "auto",
  ) => svc.set({ mode, automation }, "operator");

  const co = { companyId: "co" };

  it("is off (and covers nothing) by default and on a malformed file", async () => {
    await fs.writeFile(path.join(dir, "autopilot.json"), "{ nope");
    const svc = await boot();
    expect(svc.isOn()).toBe(false);
    expect(svc.isPaused()).toBe(false);
    expect(svc.mode()).toBe("manual");
    expect(svc.coversApproval({ kind: "channel", action: "channel-reply" })).toBe(false);
  });

  it("levelsAnywhere is the highest cell anywhere, capped by the mode", async () => {
    const svc = await boot();
    await run(svc, treeOf({ co: { autoDecideGoals: "auto" } }), "semi");
    expect(svc.levelsAnywhere().autoDecideGoals).toBe("semi");
    expect(svc.levelsAnywhere().autoReview).toBe("manual");
    expect(svc.levelsAt({}).autoDecideGoals).toBe("manual");
  });

  it("reports the pending count and mode but never decides a pending approval", async () => {
    const approve = { calls: 0 };
    const approvals = {
      list: async () => [{ id: "a1" }, { id: "a2" }],
      approve: async () => {
        approve.calls++;
      },
    } as unknown as ApprovalsService;
    const svc = new AutopilotService(dir, approvals);
    await svc.onModuleInit();
    expect(await run(svc, treeOf({ co: { autoReview: "auto" } }))).toMatchObject({
      paused: false,
      mode: "auto",
      pendingApprovals: 2,
    });
    expect(approve.calls).toBe(0);
  });

  it("the tree's auto cells drive the overlay in auto mode; ci covers the fix-ci push", async () => {
    const svc = await boot();
    await run(svc, treeOf({ co: { autoAddressComments: "auto" } }));
    const pr = (kind: "pr-review" | "pr-address-comments" | "pr-fix-ci") =>
      kind === "pr-review"
        ? ({ kind, action: "github.pr.review" } as const)
        : kind === "pr-fix-ci"
          ? ({ kind, action: "git.push" } as const)
          : ({ kind, action: "github.pr.comment" } as const);
    expect(svc.coversApproval(pr("pr-review"), undefined, undefined, co)).toBe(false);
    expect(svc.coversApproval(pr("pr-address-comments"), undefined, undefined, co)).toBe(true);
    // No cell = manual: the same approval elsewhere is not covered.
    expect(svc.coversApproval(pr("pr-address-comments"))).toBe(false);
    expect(svc.coversApproval(pr("pr-fix-ci"), "f/x", true, co)).toBe(false);
    await run(svc, treeOf({ co: { autoFixCi: "auto" } }));
    expect(svc.coversApproval(pr("pr-fix-ci"), "f/x", true, co)).toBe(true);
    const reloaded = await boot();
    expect(reloaded.mode()).toBe("auto");
    expect(reloaded.scope(co)).toEqual({
      reviews: false,
      comments: false,
      communication: false,
      ci: true,
    });
  });

  it("semi cells do not cover the overlay but start work", async () => {
    const svc = await boot();
    await run(svc, treeOf({ co: { autoReview: "semi", autoImplement: "semi" } }));
    expect(svc.scope(co).reviews).toBe(false);
    expect(
      svc.coversApproval(
        { kind: "pr-review", action: "github.pr.review" },
        undefined,
        undefined,
        co,
      ),
    ).toBe(false);
    expect(svc.automationFor(co)).toMatchObject({ autoReview: true, autoImplement: true });
    expect(svc.isOn()).toBe(false);
  });

  it("effective level = the lower of the mode and the cell; an unset place is manual even in auto", async () => {
    const svc = await boot();
    await run(svc, treeOf({ co: { autoReview: "auto", autoImplement: "semi" } }), "semi");
    expect(svc.levelsAt(co)).toMatchObject({ autoReview: "semi", autoImplement: "semi" });
    expect(svc.isOn()).toBe(false);
    await svc.set({ mode: "auto" }, "operator");
    expect(svc.levelsAt(co)).toMatchObject({ autoReview: "auto", autoImplement: "semi" });
    expect(svc.levelsAt({ companyId: "unset" }).autoReview).toBe("manual");
    expect(svc.levelsAt({}).autoReview).toBe("manual");
    expect(svc.isOn()).toBe(true);
  });

  it("mode manual is the master off: cells stay stored and apply again once raised", async () => {
    const svc = await boot();
    const devrel = { companyId: "co", teamId: "devrel" };
    const tree = treeOf({ co: { autoFixCi: "auto" } }, { devrel: { autoReview: "auto" } });
    await run(svc, tree);
    await svc.set({ mode: "manual" }, "chat");
    expect(svc.isOn()).toBe(false);
    expect(Object.values(svc.automationFor(devrel)).some(Boolean)).toBe(false);
    expect(svc.scopeAnywhere()).toEqual({
      reviews: false,
      comments: false,
      communication: false,
      ci: false,
    });
    expect((await svc.status()).automation).toEqual(tree);
    await svc.set({ mode: "auto" }, "operator");
    expect(svc.scope(devrel).reviews).toBe(true);
  });

  it("set(): omitted mode is kept, an unchanged mode is a no-op, the summary names the mode", async () => {
    const recorded: string[] = [];
    const activity = {
      record: async (e: { summary: string }) => void recorded.push(e.summary),
    } as never;
    const svc = new AutopilotService(dir, undefined, activity);
    await svc.onModuleInit();
    await svc.set({ mode: "semi" }, "operator");
    expect(recorded.at(-1)).toContain("mode: semi");
    await svc.set({ mode: "semi" }, "operator");
    expect(recorded).toHaveLength(1);
    await svc.set({ paused: true }, "chat");
    expect(svc.mode()).toBe("semi");
  });

  it("resolves the overlay where the approval acts (team > company)", async () => {
    const svc = await boot();
    await run(
      svc,
      treeOf({ co: { autoCommunicate: "auto" } }, { quiet: { autoCommunicate: "manual" } }),
    );
    const reply = { kind: "channel", action: "channel-reply" } as const;
    expect(svc.coversApproval(reply)).toBe(false);
    expect(svc.coversApproval(reply, undefined, undefined, co)).toBe(true);
    expect(
      svc.coversApproval(reply, undefined, undefined, { companyId: "co", teamId: "quiet" }),
    ).toBe(false);
  });

  it("a team-only tree covers a PR of that team, at both the approval and the gate check", async () => {
    const svc = await boot();
    await run(svc, treeOf({}, { devrel: { autoReview: "auto", autoAddressComments: "auto" } }));
    const review = { kind: "pr-review", action: "github.pr.review" } as const;
    const devrelPr = [
      { companyId: "co", teamId: "other" },
      { companyId: "co", teamId: "devrel" },
    ];
    expect(svc.coversApproval(review)).toBe(false);
    expect(svc.coversApproval(review, undefined, undefined, devrelPr)).toBe(true);
    expect(svc.coversApproval(review, undefined, undefined, [{ teamId: "other" }])).toBe(false);
    const comment = { action: "gh.pr_comment" } as const;
    expect(
      svc.coversRule("floor-gh.pr_comment", comment, {
        scope: "reviews",
        at: [{ teamId: "other" }],
      }),
    ).toBe(false);
    expect(svc.coversRule("floor-gh.pr_comment", comment, { scope: "reviews", at: devrelPr })).toBe(
      true,
    );
  });

  it("isOn: auto mode, not paused and some cell anywhere is auto", async () => {
    const svc = await boot();
    expect(svc.isOn()).toBe(false);
    await run(svc, treeOf(CO, { t: { autoReview: "auto" } }));
    expect(svc.isOn()).toBe(true);
    expect(svc.scopeAnywhere().reviews).toBe(true);
    expect(svc.scope().reviews).toBe(false);
    await svc.set({ paused: true }, "chat");
    expect(svc.isOn()).toBe(false);
    expect(svc.isPaused()).toBe(true);
  });

  it("isOn: a project-only auto cell turns the overlay on, and covers only that project", async () => {
    const svc = await boot();
    await run(svc, treeOf(CO, {}, { p: { autoAddressComments: "auto" } }));
    expect(svc.isOn()).toBe(true);
    expect(svc.scope({ projectId: "p" }).comments).toBe(true);
    expect(svc.scope({ projectId: "other" }).comments).toBe(false);
    expect(svc.scope().comments).toBe(false);
  });

  it("paused blocks the scope and every start, but keeps the tree for resume", async () => {
    const svc = await boot();
    const all = treeOf({
      co: {
        autoReview: "auto",
        autoAddressComments: "auto",
        autoImplement: "auto",
        autoCommunicate: "auto",
        autoFixCi: "auto",
        autoDecideGoals: "auto",
      },
    });
    await run(svc, all);
    expect(svc.scope(co)).toEqual({ reviews: true, comments: true, communication: true, ci: true });
    await svc.set({ paused: true }, "chat");
    expect(svc.scope(co)).toEqual({
      reviews: false,
      comments: false,
      communication: false,
      ci: false,
    });
    expect(svc.scopeAnywhere().reviews).toBe(false);
    expect(Object.values(svc.automationFor(co)).some(Boolean)).toBe(false);
    expect((await svc.status()).automation).toEqual(all);
    await svc.set({ paused: false }, "operator");
    expect(svc.scope(co).reviews).toBe(true);
    expect((await boot()).isOn()).toBe(true);
  });

  it("migrates a legacy (level full) file on read: toggles to auto, mode from the old row", async () => {
    await fs.writeFile(
      path.join(dir, "autopilot.json"),
      JSON.stringify({
        level: "full",
        scope: { reviews: true, comments: true, communication: true },
        automation: {
          global: { autoImplement: false, autoReview: true, autoAddressComments: false },
          companies: { co: { autoReview: true, autoCommunicate: true } },
        },
      }),
    );
    const svc = await boot();
    // The old global row is mixed (manual present): the lowest level becomes the mode.
    expect(svc.mode()).toBe("manual");
    expect(svc.automation()?.companies.co).toEqual({ autoReview: "auto", autoCommunicate: "auto" });
    expect(svc.automation()).not.toHaveProperty("global");
  });

  it("a uniform legacy full row becomes mode auto", async () => {
    await fs.writeFile(
      path.join(dir, "autopilot.json"),
      JSON.stringify({
        level: "full",
        automation: {
          global: {
            autoImplement: true,
            autoReview: true,
            autoAddressComments: true,
            autoCommunicate: true,
            autoFixCi: true,
            autoDecideGoals: true,
          },
          companies: { co: { autoReview: true } },
        },
      }),
    );
    const svc = await boot();
    expect(svc.mode()).toBe("auto");
    expect(svc.scope(co).reviews).toBe(true);
  });

  it("a legacy full state without a tree starts nothing and covers nothing", async () => {
    await fs.writeFile(path.join(dir, "autopilot.json"), JSON.stringify({ level: "full" }));
    const svc = await boot();
    expect(svc.scopeAnywhere()).toEqual({
      reviews: false,
      comments: false,
      communication: false,
      ci: false,
    });
    expect(svc.isOn()).toBe(false);
  });

  it("a legacy off file starts work (semi mode) but covers nothing", async () => {
    await fs.writeFile(
      path.join(dir, "autopilot.json"),
      JSON.stringify({
        level: "off",
        automation: {
          global: {
            autoImplement: true,
            autoReview: true,
            autoAddressComments: true,
            autoCommunicate: true,
            autoFixCi: true,
            autoDecideGoals: true,
          },
          companies: { co: { autoImplement: true } },
        },
      }),
    );
    const svc = await boot();
    expect(svc.mode()).toBe("semi");
    expect(svc.automationFor(co).autoImplement).toBe(true);
    expect(svc.scopeAnywhere().reviews).toBe(false);
    expect(svc.isOn()).toBe(false);
  });

  it("re-setting the current state is a no-op (no file write)", async () => {
    const svc = await boot();
    await svc.set({ paused: false }, "chat");
    await svc.set({ mode: "manual" }, "chat");
    await expect(fs.readFile(path.join(dir, "autopilot.json"), "utf8")).rejects.toThrow();
  });

  const tree = treeOf({ co: { autoImplement: "semi" } });

  it("stores the tree, keeps it across pause, and resolves starts only while running", async () => {
    const svc = await boot();
    await run(svc, tree);
    expect(svc.automationFor(co).autoImplement).toBe(true);
    const onDisk = JSON.parse(await fs.readFile(path.join(dir, "autopilot.json"), "utf8"));
    expect(onDisk.automation).toEqual(tree);
    expect(onDisk.mode).toBe("auto");

    await svc.set({ paused: true }, "chat");
    expect(svc.automationFor(co).autoImplement).toBe(false);
    expect((await svc.status()).automation).toEqual(tree);

    await svc.set({ paused: false }, "operator");
    expect(svc.automationFor(co).autoImplement).toBe(true);
    expect((await boot()).automationFor(co).autoImplement).toBe(true);
  });

  it("a changed tree alone counts as a change", async () => {
    const svc = await boot();
    await run(svc, tree);
    await svc.set(
      { automation: treeOf({ co: { autoImplement: "semi", autoReview: "semi" } }) },
      "operator",
    );
    expect(svc.automationFor(co).autoReview).toBe(true);
  });

  it("a malformed automation block makes the whole file read as the default", async () => {
    await fs.writeFile(
      path.join(dir, "autopilot.json"),
      JSON.stringify({
        paused: false,
        automation: { companies: { co: { autoImplement: "yes" } } },
      }),
    );
    const svc = await boot();
    expect(svc.isOn()).toBe(false);
    expect(svc.mode()).toBe("manual");
    expect(svc.automation()).toBeUndefined();
  });

  it("a goals cell resolves per place and never turns the overlay on", async () => {
    const svc = await boot();
    const devrel = { companyId: "co", teamId: "devrel" };
    await run(
      svc,
      treeOf(
        { co: { autoDecideGoals: "auto" } },
        { devrel: { autoFixCi: "semi" } },
        { p: { autoDecideGoals: "manual" } },
      ),
    );
    expect(svc.levelsAt(devrel)).toMatchObject({ autoDecideGoals: "auto", autoFixCi: "semi" });
    expect(svc.levelsAt({ projectId: "p" }).autoDecideGoals).toBe("manual");
    expect(svc.levelsAt({}).autoDecideGoals).toBe("manual");
    expect(svc.isOn()).toBe(false);
    expect(svc.scope(devrel).ci).toBe(false);
  });

  it("raising the table is judged on the cells, not the mode cap: a dormant cell is still a raise", () => {
    // Mode manual would cap both to manual, but the stored table is raised all the same.
    expect(automationRaises(treeOf(), treeOf({}, {}, { p: { autoDecideGoals: "semi" } }))).toBe(
      true,
    );
    expect(
      automationRaises(
        treeOf({}, {}, { p: { autoDecideGoals: "semi" } }),
        treeOf({}, {}, { p: { autoDecideGoals: "semi" } }),
      ),
    ).toBe(false);
  });
});
