import { describe, expect, it } from "vitest";
import { AutopilotStatusSchema, SetAutopilotInputSchema } from "./autopilot.schema";
import {
  ACTION_OF_RULE,
  AUTONOMY_ACTIONS,
  AUTONOMY_ACTION_IDS,
  type AutonomyActions,
  AutonomyActionsSchema,
  NO_ACTION_OVERRIDES,
  RETIRED_RULE_IDS,
  actionDecision,
  actionsFromGateRules,
  resolveActionLevel,
} from "./autonomy-actions";
import type { GlobalGateRule } from "../gates/gate.schema";

// Test-only reach into the API's real catalog. A non-literal specifier keeps the API out of the
// contracts tsc program (its rootDir is src); contracts never depend on the API at runtime.
const API_GATE_RULES = "../../../../apps/api/src/gate-rules/gate-rules.storage.service";
const { SYSTEM_RULES } = (await import(/* @vite-ignore */ API_GATE_RULES)) as {
  SYSTEM_RULES: GlobalGateRule[];
};

// The real catalog, so a stock rule here is exactly what today's engine seeds and reads.
const SYSTEM_RULE_IDS = SYSTEM_RULES.map((r) => r.id);

// A stored rule as today's reader accepts it: a floor rule is its SYSTEM_RULES entry with the
// given decision (`ask` keeps a human resolve), any other id a bare rule built from `extra`.
const rule = (id: string, decision: string, extra: Record<string, unknown> = {}) => {
  const sys = SYSTEM_RULES.find((r) => r.id === id);
  if (id.startsWith("floor-") && !sys) throw new Error(`no system rule ${id}`);
  const { resolve, ...base } = sys ?? { id, resolve: undefined };
  return {
    ...base,
    decision,
    ...(decision === "ask" ? { resolve: resolve ?? { type: "human" } } : {}),
    ...extra,
  };
};

// The operator's live gate-rules.json (2026-12-07): 22 floor-* + 5 starter gr-* rules.
const LIVE = [
  rule("floor-shell.opaque", "notify"),
  rule("floor-mcp.read", "notify"),
  rule("floor-mcp.write", "allow"),
  rule("floor-gh.pr_comment", "allow"),
  rule("floor-overwrite", "allow"),
  rule("floor-move", "allow"),
  rule("floor-purchase", "ask"),
  rule("floor-payment", "ask"),
  rule("floor-git.force_push", "allow"),
  rule("floor-git.push", "allow"),
  rule("floor-gh.api_write", "allow"),
  rule("floor-send_email", "ask"),
  rule("floor-delete", "notify"),
  rule("floor-jira.create_issue", "ask"),
  rule("floor-spend-past-cap", "ask"),
  rule("floor-agent.propose_new", "ask"),
  rule("floor-deploy", "ask"),
  rule("floor-operator.question", "ask"),
  rule("floor-pr.merge", "deny"),
  rule("floor-channel-reply", "notify"),
  rule("floor-agent.delegate", "notify"),
  rule("floor-pr.open", "notify"),
  rule("gr-push-main", "ask", {
    match: [{ type: "action", action: "git.push", branch: "main" }],
    resolve: { type: "human" },
  }),
  rule("gr-merge", "ask", { match: [{ type: "action", action: "merge" }] }),
  rule("gr-deploy-work", "ask", { match: [{ type: "action", action: "deploy" }] }),
  rule("gr-feature-push", "notify", { match: [{ type: "scope", scope: "feature/*" }] }),
  rule("gr-big-purchase", "ask", { match: [{ type: "threshold", metric: "purchase.amount" }] }),
];

const actions = (patch: Partial<AutonomyActions>): AutonomyActions => ({
  ...NO_ACTION_OVERRIDES,
  ...patch,
});

describe("AUTONOMY_ACTIONS catalog", () => {
  it("maps every system rule to exactly one action", () => {
    const mapped = AUTONOMY_ACTION_IDS.flatMap((id) => AUTONOMY_ACTIONS[id].ruleIds);
    expect([...mapped].sort()).toEqual([...SYSTEM_RULE_IDS].sort());
    for (const id of SYSTEM_RULE_IDS) expect(ACTION_OF_RULE[id]).toBeDefined();
    expect(AUTONOMY_ACTION_IDS).toHaveLength(19);
  });

  it("locks payment and operatorQuestion at semi", () => {
    const locked = AUTONOMY_ACTION_IDS.filter((id) => AUTONOMY_ACTIONS[id].ceiling);
    expect(locked).toEqual(["payment", "operatorQuestion"]);
  });
});

describe("resolveActionLevel", () => {
  it("is the built-in default with no actions or no place", () => {
    expect(resolveActionLevel(undefined, "merge", {})).toBe("manual");
    expect(resolveActionLevel(undefined, "prOpen", [])).toBe("auto");
  });

  it("nearest explicit value wins: a project auto beats a company manual", () => {
    const a = actions({
      defaults: { merge: "semi" },
      companies: { acme: { merge: "manual" } },
      projects: { web: { merge: "auto" } },
    });
    expect(resolveActionLevel(a, "merge", { companyId: "acme", projectId: "web" })).toBe("auto");
    expect(resolveActionLevel(a, "merge", { companyId: "acme" })).toBe("manual");
    expect(resolveActionLevel(a, "merge", {})).toBe("semi");
  });

  it("counts a team only when it is in the place", () => {
    const a = actions({ teams: { devrel: { push: "manual" } } });
    expect(resolveActionLevel(a, "push", { companyId: "acme", teamId: "devrel" })).toBe("manual");
    expect(resolveActionLevel(a, "push", { companyId: "acme" })).toBe("semi");
  });

  it("tolerates a tree without teams/projects", () => {
    const a = { defaults: { push: "auto" } } as unknown as AutonomyActions;
    expect(resolveActionLevel(a, "push", { teamId: "x", projectId: "y" })).toBe("auto");
  });

  it("caps payment and operatorQuestion at semi, even from defaults", () => {
    const a = actions({
      defaults: { payment: "auto", operatorQuestion: "auto" },
      projects: { web: { payment: "auto" } },
    });
    expect(resolveActionLevel(a, "payment", {})).toBe("semi");
    expect(resolveActionLevel(a, "payment", { projectId: "web" })).toBe("semi");
    expect(resolveActionLevel(a, "operatorQuestion", {})).toBe("semi");
    expect(resolveActionLevel(actions({ defaults: { payment: "manual" } }), "payment", {})).toBe(
      "manual",
    );
  });

  it("several places give the strictest", () => {
    const a = actions({ projects: { a: { push: "auto" }, b: { push: "manual" } } });
    expect(resolveActionLevel(a, "push", [{ projectId: "a" }, { projectId: "b" }])).toBe("manual");
    expect(resolveActionLevel(a, "push", [{ projectId: "a" }])).toBe("auto");
  });
});

describe("actionDecision", () => {
  it("maps manual→deny, semi→ask + human, auto→allow", () => {
    expect(actionDecision("manual")).toEqual({ decision: "deny" });
    expect(actionDecision("semi")).toEqual({ decision: "ask", resolve: { type: "human" } });
    expect(actionDecision("auto")).toEqual({ decision: "allow" });
  });
});

describe("actionsFromGateRules", () => {
  it("migrates the live file: only differences into defaults, gr-push-main into pushBranches", () => {
    const out = actionsFromGateRules(LIVE);
    expect(out).toEqual({
      defaults: {
        push: "auto",
        forcePush: "auto",
        githubWrite: "auto",
        mcpWrite: "auto",
        delete: "auto",
        move: "auto",
        opaqueShell: "auto",
      },
      companies: {},
      teams: {},
      projects: {},
      pushBranches: { main: "semi" },
    });
    // The effective root equals today's decisions mapped.
    const decisionOf = (d: string) =>
      d === "deny" ? "manual" : d === "ask" ? "semi" : ("auto" as const);
    for (const r of LIVE.filter((x) => x.id.startsWith("floor-"))) {
      const id = ACTION_OF_RULE[r.id];
      if (!id) throw new Error(r.id);
      if (AUTONOMY_ACTIONS[id].ruleIds.length === 1) {
        expect(resolveActionLevel(out, id, {})).toBe(decisionOf(r.decision));
      }
    }
    for (const id of RETIRED_RULE_IDS) expect(JSON.stringify(out)).not.toContain(id);
  });

  it("a merged row takes the stricter value", () => {
    const pay = actionsFromGateRules([
      rule("floor-payment", "ask"),
      rule("floor-purchase", "allow"),
      rule("floor-spend-past-cap", "allow"),
    ]);
    expect(resolveActionLevel(pay, "payment", {})).toBe("semi");
    const gh = actionsFromGateRules([
      rule("floor-gh.api_write", "allow"),
      rule("floor-gh.pr_comment", "ask"),
    ]);
    expect(resolveActionLevel(gh, "githubWrite", {})).toBe("semi");
    expect(gh.defaults).toEqual({});
  });

  it("counts a missing rule of a merged row as the built-in default", () => {
    const gh = actionsFromGateRules([rule("floor-gh.api_write", "allow")]);
    expect(resolveActionLevel(gh, "githubWrite", {})).toBe("semi");
  });

  it("caps a migrated ceiling row: payment all allow stores nothing", () => {
    const pay = actionsFromGateRules([
      rule("floor-payment", "allow"),
      rule("floor-purchase", "allow"),
      rule("floor-spend-past-cap", "allow"),
    ]);
    expect(pay.defaults).toEqual({});
  });

  it("a schema-invalid entry counts as the built-in, never as permissive", () => {
    const broken = actionsFromGateRules([
      { id: "floor-pr.merge", decision: "allow", match: "broken" },
      { id: "floor-git.push", decision: "allow" },
    ]);
    expect(resolveActionLevel(broken, "merge", {})).toBe("manual");
    expect(resolveActionLevel(broken, "push", {})).toBe("semi");
    // It also caps a valid looser copy of the same id.
    const dup = actionsFromGateRules([
      rule("floor-git.push", "allow"),
      { id: "floor-git.push", decision: "allow", match: [] },
    ]);
    expect(resolveActionLevel(dup, "push", {})).toBe("semi");
  });

  it("a duplicated id takes its strictest copy", () => {
    const out = actionsFromGateRules([rule("floor-move", "ask"), rule("floor-move", "allow")]);
    expect(resolveActionLevel(out, "move", {})).toBe("semi");
    const merge = actionsFromGateRules([
      rule("floor-pr.merge", "deny"),
      rule("floor-pr.merge", "allow"),
    ]);
    expect(resolveActionLevel(merge, "merge", {})).toBe("manual");
  });

  it("a non-stock match may only tighten", () => {
    const narrowed = actionsFromGateRules([
      rule("floor-git.push", "allow", {
        match: [{ type: "action", action: "git.push", branch: "release" }],
      }),
    ]);
    expect(resolveActionLevel(narrowed, "push", {})).toBe("semi");
    const tighter = actionsFromGateRules([
      rule("floor-overwrite", "ask", { match: [{ type: "scope", scope: "src/*" }] }),
    ]);
    expect(resolveActionLevel(tighter, "overwrite", {})).toBe("semi");
    const anyBranch = actionsFromGateRules([
      rule("floor-git.push", "allow", {
        match: [{ type: "action", action: "git.push", branch: "*" }],
      }),
    ]);
    expect(resolveActionLevel(anyBranch, "push", {})).toBe("auto");
  });

  it("a department-tagged system rule never loosens the global level", () => {
    const tagged = actionsFromGateRules([rule("floor-git.push", "allow", { department: "eng" })]);
    expect(resolveActionLevel(tagged, "push", {})).toBe("semi");
    const stricter = actionsFromGateRules([rule("floor-overwrite", "ask", { department: "eng" })]);
    expect(resolveActionLevel(stricter, "overwrite", {})).toBe("semi");
  });

  it("a schema-invalid gr-push-main tightens main, never loosens it", () => {
    const broken = actionsFromGateRules([
      { id: "gr-push-main", decision: "allow", match: [{ action: "git.push", branch: "main" }] },
    ]);
    expect(broken.pushBranches).toEqual({ main: "semi" });
  });

  it("gr-push-main without a usable match still tightens main", () => {
    expect(actionsFromGateRules([{ id: "gr-push-main", decision: "ask" }]).pushBranches).toEqual({
      main: "semi",
    });
  });

  it("without gr-push-main there are no push branches", () => {
    expect(actionsFromGateRules([rule("floor-git.push", "allow")]).pushBranches).toEqual({});
  });

  it("garbage or a non-array gives empty actions", () => {
    expect(actionsFromGateRules(null)).toEqual(NO_ACTION_OVERRIDES);
    expect(actionsFromGateRules({ rules: [] })).toEqual(NO_ACTION_OVERRIDES);
    expect(actionsFromGateRules([1, "x", { id: "floor-push", decision: "maybe" }])).toEqual(
      NO_ACTION_OVERRIDES,
    );
    expect(actionsFromGateRules(null)).not.toBe(NO_ACTION_OVERRIDES);
  });
});

describe("schemas", () => {
  it("AutonomyActionsSchema fills missing records and rejects unknown levels", () => {
    expect(AutonomyActionsSchema.parse({})).toEqual(NO_ACTION_OVERRIDES);
    expect(AutonomyActionsSchema.safeParse({ defaults: { push: "maybe" } }).success).toBe(false);
  });

  it("the status and set schemas accept actions", () => {
    const a = { defaults: { merge: "auto" }, pushBranches: { main: "semi" } };
    const status = AutopilotStatusSchema.parse({
      paused: false,
      mode: "semi",
      pendingApprovals: 0,
      actions: a,
    });
    expect(status.actions?.defaults.merge).toBe("auto");
    expect(SetAutopilotInputSchema.parse({ actions: a }).actions?.pushBranches).toEqual({
      main: "semi",
    });
  });
});
