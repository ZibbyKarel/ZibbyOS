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

/** Every covered capability `auto` (implement stays manual: it lifts no gate). */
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
/** Running with the overlay on / paused (every gate asks again). */
const ON = { paused: false, mode: "auto", automation: AUTO_TREE } as const;
const OFF = { paused: true } as const;

/** Phase 4 — the autopilot overlay in the gate evaluator. */
describe("GateEvaluatorService — autopilot overlay", () => {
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
    catalog = new GateRulesStorageService(dir, autopilot);
    policy = new PolicyStorageService(catalog);
    await catalog.onModuleInit();
    evaluator = new GateEvaluatorService(
      policy,
      undefined,
      activity,
      catalog,
      undefined,
      autopilot,
    );
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const evalFloor = async (
    action: IntendedAction,
    own: Parameters<typeof evaluator.ownRules>[0] = {},
  ) => evaluator.evaluate(await evaluator.rulesForAgent(own), action);

  const covered: IntendedAction[] = [
    { action: "gh.pr_comment" },
    { action: "git.push", branch: "zibby/run-1-fix" },
  ];
  const untouched: IntendedAction[] = [
    { action: "pr.merge" },
    { action: "deploy" },
    { action: "payment" },
    { action: "purchase" },
    { action: "spend-past-cap" },
    { action: "delete" },
    { action: "git.force_push", branch: "zibby/run-1-fix" },
    { action: "gh.api_write" },
    { action: "send_email" },
    { action: "operator.question" },
    { action: "git.push", branch: "main" },
    { action: "git.push", branch: "feature/x" },
    { action: "git.push" },
    { action: "git.push", branch: "zibby/" },
  ];

  it("paused/default: covered actions still ask", async () => {
    for (const a of covered) expect((await evalFloor(a)).decision).toBe("ask");
    await autopilot.set(ON, "operator");
    await autopilot.set(OFF, "chat");
    for (const a of covered) expect((await evalFloor(a)).decision).toBe("ask");
  });

  it("full: covered asks resolve as act-then-report, marked and recorded", async () => {
    await autopilot.set(ON, "operator");
    for (const a of covered) {
      expect(await evalFloor(a)).toMatchObject({ decision: "notify", via: "autopilot" });
    }
    expect(recorded.filter((e) => e.kind === "autopilot-action")).toHaveLength(2);
    expect(recorded.find((e) => e.kind === "autopilot-changed")?.refs).toMatchObject({
      status: "running",
      decision: "operator",
    });
  });

  it("full: a deny / Never rule and every non-covered ask are not loosened", async () => {
    const before = await Promise.all(untouched.map((a) => evalFloor(a)));
    await autopilot.set(ON, "operator");
    const after = await Promise.all(untouched.map((a) => evalFloor(a)));
    expect(after).toEqual(before);
    expect(after.find((_, i) => untouched[i]?.action === "pr.merge")?.decision).toBe("deny");
    expect(after.every((e) => e.via === undefined)).toBe(true);
  });

  /** The real chain: hook classification → the runner's schema parse → evaluation. */
  const pushIntent = (command: string): IntendedAction =>
    IntendedActionSchema.parse(classifyEvent({ tool_name: "Bash", tool_input: { command } }));

  it("a multi-refspec push that includes main is never lifted and a main rule still sees it", async () => {
    await catalog.create({
      name: "No push to main",
      match: [{ type: "action", action: "git.push", branch: "main" }],
      decision: "deny",
    });
    for (const [level, state] of [
      ["off", OFF],
      ["full", ON],
    ] as const) {
      await autopilot.set(state, "operator");
      for (const cmd of ["git push origin zibby/1-x main", "git push origin zibby/1-x HEAD:main"]) {
        expect((await evalFloor(pushIntent(cmd))).decision, `${level}: ${cmd}`).toBe("deny");
      }
    }
  });

  it("only one plain refspec onto zibby/* is lifted", async () => {
    await autopilot.set(ON, "operator");
    expect(await evalFloor(pushIntent("git push origin HEAD:zibby/1-x"))).toMatchObject({
      decision: "notify",
      via: "autopilot",
    });
    for (const cmd of [
      "git push origin zibby/1-x zibby/2-y",
      "git push --tags origin zibby/1-x",
      "git push origin :zibby/1-x",
      "git push -o ci.skip origin zibby/1-x",
    ]) {
      expect((await evalFloor(pushIntent(cmd))).decision, cmd).toBe("ask");
    }
  });

  it("another matching global ask on the same push still wins (strictest global)", async () => {
    await catalog.create({
      name: "Push zibby/x",
      match: [{ type: "action", action: "git.push", branch: "zibby/run-1-fix" }],
      decision: "ask",
      resolve: { type: "human" },
    });
    await autopilot.set(ON, "operator");
    expect((await evalFloor({ action: "git.push", branch: "zibby/run-1-fix" })).decision).toBe(
      "ask",
    );
  });

  it("an agent's own ask / deny / legacy requires_approval still wins", async () => {
    await autopilot.set(ON, "operator");
    const action = { action: "gh.pr_comment" };
    const ask = {
      gates: [
        {
          match: [{ type: "action" as const, action: "gh.pr_comment" }],
          decision: "ask" as const,
          resolve: { type: "human" as const },
        },
      ],
    };
    const deny = {
      gates: [
        {
          match: [{ type: "action" as const, action: "gh.pr_comment" }],
          decision: "deny" as const,
        },
      ],
    };
    expect((await evalFloor(action, ask)).decision).toBe("ask");
    expect((await evalFloor(action, deny)).decision).toBe("deny");
    expect((await evalFloor(action, { requires_approval: true })).decision).toBe("ask");
    // An agent allow doesn't become stricter or weaker: autopilot's notify stands.
    const allow = {
      gates: [
        {
          match: [{ type: "action" as const, action: "gh.pr_comment" }],
          decision: "allow" as const,
        },
      ],
    };
    expect(await evalFloor(action, allow)).toMatchObject({ decision: "notify", via: "autopilot" });
  });

  it("an existing gh.api_write rule still hits a comment POST (gh.pr_comment is its subclass)", async () => {
    const rule = await catalog.create({
      name: "No GitHub writes",
      match: [{ type: "action", action: "gh.api_write" }],
      decision: "deny",
    });
    for (const [level, state] of [
      ["off", OFF],
      ["full", ON],
    ] as const) {
      await autopilot.set(state, "operator");
      expect((await evalFloor({ action: "gh.pr_comment" })).decision, level).toBe("deny");
    }
    await catalog.update(rule.id, {
      name: rule.name,
      match: rule.match,
      decision: "ask",
      resolve: { type: "human" },
    });
    for (const [level, state] of [
      ["off", OFF],
      ["full", ON],
    ] as const) {
      await autopilot.set(state, "operator");
      expect((await evalFloor({ action: "gh.pr_comment" })).decision, level).toBe("ask");
    }
    // An agent's own gh.api_write ask also still covers comments.
    const own = {
      gates: [
        {
          match: [{ type: "action" as const, action: "gh.api_write" }],
          decision: "ask" as const,
          resolve: { type: "human" as const },
        },
      ],
    };
    expect((await evalFloor({ action: "gh.pr_comment" }, own)).decision).toBe("ask");
  });

  it("the GitHub write action set to manual (deny) also denies comments under autopilot", async () => {
    await autopilot.set(
      {
        ...ON,
        actions: { ...structuredClone(NO_ACTION_OVERRIDES), defaults: { githubWrite: "manual" } },
      },
      "operator",
    );
    expect((await evalFloor({ action: "gh.pr_comment" })).decision).toBe("deny");
  });

  it("a department's own ask still wins", async () => {
    await catalog.create({
      name: "Dev asks on comments",
      match: [{ type: "action", action: "gh.pr_comment" }],
      decision: "ask",
      resolve: { type: "human" },
      department: "dev",
    });
    await autopilot.set(ON, "operator");
    const rules = await evaluator.rulesForAgentInDepartment({}, "dev");
    expect(evaluator.evaluate(rules, { action: "gh.pr_comment" }).decision).toBe("ask");
  });

  it("never rewrites the rules; turning off restores the exact previous evaluation", async () => {
    const listBefore = await catalog.list();
    const all = [...covered, ...untouched];
    const before = await Promise.all(all.map((a) => evalFloor(a)));
    await autopilot.set(ON, "operator");
    await Promise.all(all.map((a) => evalFloor(a)));
    await autopilot.set(OFF, "chat");
    expect(await Promise.all(all.map((a) => evalFloor(a)))).toEqual(before);
    expect(await catalog.list()).toEqual(listBefore);
    await expect(fs.access(path.join(dir, "gate-rules.json"))).rejects.toThrow();
  });

  it("todo-32: a push branch entry is never lifted, and push semi at the place still lifts zibby/*", async () => {
    await autopilot.set(
      {
        ...ON,
        actions: {
          ...structuredClone(NO_ACTION_OVERRIDES),
          pushBranches: { "zibby/run-1-fix": "semi" },
        },
      },
      "operator",
    );
    // The branch entry asks and is not on the overlay's allowlist: the strictest floor wins.
    expect(await evalFloor({ action: "git.push", branch: "zibby/run-1-fix" })).toMatchObject({
      decision: "ask",
      ruleId: "floor-git.push.branch-zibby_run-1-fix",
    });
    expect(await evalFloor({ action: "git.push", branch: "zibby/run-2-fix" })).toMatchObject({
      decision: "notify",
      via: "autopilot",
    });
  });

  it("a push onto the operator's own PR head is lifted only with that context", async () => {
    await autopilot.set(ON, "operator");
    const push = { action: "git.push", branch: "feature/mine" };
    expect(await evaluator.autopilotDecides(push, [])).toBe(false);
    expect(
      await evaluator.autopilotDecides(push, [], undefined, { ownedBranch: "feature/mine" }),
    ).toBe(true);
    expect(await evaluator.autopilotDecides(push, [], undefined, { ownedBranch: "other" })).toBe(
      false,
    );
    // A hook intent never carries the context: the same push still asks.
    expect((await evalFloor(push)).decision).toBe("ask");
  });

  it("a branch rule on the owned head still wins", async () => {
    await catalog.create({
      name: "No push to main",
      match: [{ type: "action", action: "git.push", branch: "main" }],
      decision: "deny",
    });
    await autopilot.set(ON, "operator");
    const push = { action: "git.push", branch: "main" };
    expect(await evaluator.autopilotDecides(push, [], undefined, { ownedBranch: "main" })).toBe(
      false,
    );
  });

  it("a PR comment is lifted only when its scope is on", async () => {
    await autopilot.set(
      {
        paused: false,
        mode: "auto",
        automation: {
          companies: {
            co: {
              autoReview: "auto",
              autoAddressComments: "manual",
              autoImplement: "manual",
              autoCommunicate: "manual",
              autoFixCi: "manual",
              autoDecideGoals: "manual",
            },
          },
          teams: {},
          projects: {},
        },
      },
      "operator",
    );
    const comment = { action: "gh.pr_comment" };
    expect((await evalFloor(comment)).decision).toBe("ask");
    expect(await evaluator.autopilotDecides(comment, [], undefined, { scope: "reviews" })).toBe(
      true,
    );
    expect(await evaluator.autopilotDecides(comment, [], undefined, { scope: "comments" })).toBe(
      false,
    );
    // A zibby/* push is not a toggle.
    expect(await evalFloor({ action: "git.push", branch: "zibby/run-1-fix" })).toMatchObject({
      via: "autopilot",
    });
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
