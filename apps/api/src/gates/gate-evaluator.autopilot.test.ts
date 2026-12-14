import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type ActivityEntry,
  type IntendedAction,
  IntendedActionSchema,
  NO_ACTION_OVERRIDES,
} from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ActivityLogService } from "../activity/activity-log.service";
import { AutopilotService } from "../autopilot/autopilot.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
// @ts-expect-error — untyped .mjs seam (same as the hook's own test).
import { classifyEvent } from "../runner/claude-approval-hook.mjs";
import { GateEvaluatorService } from "./gate-evaluator.service";
import { PolicyStorageService } from "./policy.storage.service";

/** Every outward capability `auto` (implement and goals stay manual). */
const AUTO_TREE = {
  companies: {
    co: {
      autoReview: "auto",
      autoAddressComments: "auto",
      autoImplement: "manual",
      autoCommunicate: "auto",
      autoFixCi: "auto",
      autoDecideGoals: "manual",
    },
  },
  teams: {},
  projects: {},
} as const;
/** Running in Automat with those cells / paused. */
const ON = { paused: false, mode: "auto", automation: AUTO_TREE } as const;
const OFF = { paused: true } as const;

/** The gate is the autonomy table only; `autoApproves` is the one rule for ZIBBY approving itself. */
describe("GateEvaluatorService — capability cells vs the gate", () => {
  let dir: string;
  let catalog: GateRulesStorageService;
  let policy: PolicyStorageService;
  let autopilot: AutopilotService;
  let evaluator: GateEvaluatorService;
  let recorded: Pick<ActivityEntry, "kind" | "summary" | "refs">[];

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "autopilot-gate-"));
    recorded = [];
    const activity = {
      record: async (e: Pick<ActivityEntry, "kind" | "summary" | "refs">) => {
        recorded.push(e);
      },
    } as unknown as ActivityLogService;
    autopilot = new AutopilotService(dir, undefined, activity);
    await autopilot.onModuleInit();
    // The system rules' decisions come from the autopilot's (empty → built-in) actions.
    catalog = new GateRulesStorageService(autopilot);
    policy = new PolicyStorageService(catalog);
    evaluator = new GateEvaluatorService(policy, undefined, activity, autopilot);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const evalFloor = (action: IntendedAction) => evaluator.evaluateAt(action);

  /** `pushBranches.main` at `level`, compiled to a floor rule that can only tighten push. */
  const withMainPush = (level: "manual" | "semi") => ({
    ...structuredClone(NO_ACTION_OVERRIDES),
    pushBranches: { main: level },
  });

  /** Table rows at `level` for push and GitHub writes (the operator's live table sets them `auto`). */
  const rows = (level: "manual" | "semi" | "auto") => ({
    ...structuredClone(NO_ACTION_OVERRIDES),
    defaults: { push: level, githubWrite: level },
  });
  const comment: IntendedAction = { action: "gh.pr_comment" };
  const push: IntendedAction = { action: "git.push", branch: "feature/mine" };
  const co = { companyId: "co" };

  const asked: IntendedAction[] = [
    comment,
    push,
    { action: "git.push", branch: "zibby/run-1-fix" },
    { action: "gh.api_write" },
  ];
  const never: IntendedAction[] = [{ action: "pr.merge" }, { action: "payment" }];

  it("(e) no capability cell changes a gate decision: the table's asks stay asks", async () => {
    const before = await Promise.all([...asked, ...never].map((a) => evalFloor(a)));
    await autopilot.set(ON, "operator");
    const after = await Promise.all([...asked, ...never].map((a) => evalFloor(a)));
    expect(after).toEqual(before);
    for (const a of asked) expect((await evalFloor(a)).decision).toBe("ask");
    expect((await evalFloor({ action: "pr.merge" })).decision).toBe("deny");
    expect(after.every((e) => !("via" in e))).toBe(true);
    expect(recorded.filter((e) => e.kind === "autopilot-action")).toHaveLength(0);
  });

  it("the table rows alone lift the asks (push / githubWrite auto)", async () => {
    await autopilot.set({ ...ON, actions: rows("auto") }, "operator");
    for (const a of [comment, push]) {
      expect(["allow", "notify"]).toContain((await evalFloor(a)).decision);
    }
    expect((await evalFloor({ action: "pr.merge" })).decision).toBe("deny");
  });

  it("(a) cell auto + table allows → auto-approves", async () => {
    await autopilot.set({ ...ON, actions: rows("auto") }, "operator");
    expect(await evaluator.autoApproves("reviews", co, comment)).toBe(true);
    expect(await evaluator.autoApproves("ci", co, push)).toBe(true);
    // No intent (the caller already asked the table): the cell alone decides.
    expect(await evaluator.autoApproves("communication", co)).toBe(true);
  });

  it("(b) cell auto + table semi for the action → stays pending", async () => {
    await autopilot.set({ ...ON, actions: rows("semi") }, "operator");
    expect(await evaluator.autoApproves("reviews", co, comment)).toBe(false);
    expect(await evaluator.autoApproves("ci", co, push)).toBe(false);
  });

  it("(b) a pushBranches entry tightens the push", async () => {
    await autopilot.set(
      {
        ...ON,
        actions: { ...rows("auto"), pushBranches: { main: "semi" } },
      },
      "operator",
    );
    expect(await evaluator.autoApproves("ci", co, { action: "git.push", branch: "main" })).toBe(
      false,
    );
    expect(await evaluator.autoApproves("ci", co, push)).toBe(true);
  });

  it("(b) a manual (deny) GitHub write never auto-approves a comment", async () => {
    await autopilot.set({ ...ON, actions: rows("manual") }, "operator");
    expect((await evalFloor(comment)).decision).toBe("deny");
    expect(await evaluator.autoApproves("reviews", co, comment)).toBe(false);
  });

  it("(c) cell semi or manual → pending, even when the table allows", async () => {
    const tree = (level: "semi" | "manual") => ({
      ...ON,
      automation: { companies: { co: { autoReview: level } }, teams: {}, projects: {} },
      actions: rows("auto"),
    });
    for (const level of ["semi", "manual"] as const) {
      await autopilot.set(tree(level), "operator");
      expect(await evaluator.autoApproves("reviews", co, comment)).toBe(false);
    }
    // Another place has no cell at all.
    await autopilot.set({ ...ON, actions: rows("auto") }, "operator");
    expect(await evaluator.autoApproves("reviews", { companyId: "other" }, comment)).toBe(false);
  });

  it("(d) paused → pending", async () => {
    await autopilot.set({ ...ON, actions: rows("auto") }, "operator");
    expect(await evaluator.autoApproves("reviews", co, comment)).toBe(true);
    await autopilot.set(OFF, "chat");
    expect(await evaluator.autoApproves("reviews", co, comment)).toBe(false);
  });

  it("any of several places with the cell auto counts; the gate is the strictest of them", async () => {
    await autopilot.set({ ...ON, actions: rows("auto") }, "operator");
    expect(await evaluator.autoApproves("reviews", [{ companyId: "x" }, co], comment)).toBe(true);
    await autopilot.set(
      {
        ...ON,
        actions: {
          ...rows("auto"),
          projects: { p: { githubWrite: "semi" } },
        },
      },
      "operator",
    );
    expect(await evaluator.autoApproves("reviews", [co, { projectId: "p" }], comment)).toBe(false);
  });

  it("without an autopilot service nothing auto-approves", async () => {
    const bare = new GateEvaluatorService(policy);
    expect(await bare.autoApproves("reviews", co, comment)).toBe(false);
  });

  /** The real chain: hook classification → the runner's schema parse → evaluation. */
  const pushIntent = (command: string): IntendedAction =>
    IntendedActionSchema.parse(classifyEvent({ tool_name: "Bash", tool_input: { command } }));

  it("a multi-refspec push that includes main is denied by a main rule", async () => {
    await autopilot.set({ ...ON, actions: withMainPush("manual") }, "operator");
    for (const cmd of ["git push origin zibby/1-x main", "git push origin zibby/1-x HEAD:main"]) {
      expect((await evalFloor(pushIntent(cmd))).decision, cmd).toBe("deny");
    }
  });

  it("never rewrites the rules or the gate-rules file", async () => {
    const listBefore = await catalog.list();
    await autopilot.set(ON, "operator");
    await autopilot.set(OFF, "chat");
    expect(await catalog.list()).toEqual(listBefore);
    await expect(fs.access(path.join(dir, "gate-rules.json"))).rejects.toThrow();
  });

  it("persists across a restart from autopilot.json", async () => {
    await autopilot.set(ON, "operator");
    const again = new AutopilotService(dir);
    await again.onModuleInit();
    expect(again.isOn()).toBe(true);
    expect(JSON.parse(await fs.readFile(path.join(dir, "autopilot.json"), "utf8"))).toMatchObject({
      paused: false,
      by: "operator",
    });
  });
});
