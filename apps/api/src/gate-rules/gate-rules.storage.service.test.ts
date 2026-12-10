import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type AutonomyActions,
  type GlobalGateRuleInput,
  GlobalGateRuleSchema,
  NO_ACTION_OVERRIDES,
  SYSTEM_RULES,
} from "@zibby/contracts";
import type { AutopilotService } from "../autopilot/autopilot.service";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GateRuleNotFoundError, SystemGateRuleError } from "./gate-rules.errors";
import { GATE_RULES_UNREADABLE_ID, GateRulesStorageService } from "./gate-rules.storage.service";

describe("GateRulesStorageService", () => {
  let dir: string;
  let store: GateRulesStorageService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "gate-rules-"));
    store = new GateRulesStorageService(dir);
    await store.onModuleInit();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const allowRule: GlobalGateRuleInput = {
    name: "Test allow",
    match: [{ type: "tool", tool: "read" }],
    decision: "allow",
  };

  it("starts with the system rules only: nothing is seeded, no starter rule", async () => {
    const rules = await store.list();
    expect(rules.map((r) => r.id)).toEqual(SYSTEM_RULES.map((r) => r.id));
    expect(rules.every((r) => r.system)).toBe(true);
    await expect(fs.access(path.join(dir, "gate-rules.json"))).rejects.toThrow();
  });

  it("appends a created rule with a fresh id, in order", async () => {
    const before = await store.list();
    const created = await store.create(allowRule);
    expect(created.id).toMatch(/^gr_/);
    const after = await store.list();
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)?.id).toBe(created.id);
  });

  it("updates a rule in place, keeping its id and position", async () => {
    const created = await store.create(allowRule);
    const updated = await store.update(created.id, { ...allowRule, decision: "deny" });
    expect(updated.id).toBe(created.id);
    expect(updated.decision).toBe("deny");
  });

  it("throws on update/remove of an unknown id", async () => {
    await expect(store.update("missing", allowRule)).rejects.toBeInstanceOf(GateRuleNotFoundError);
    await expect(store.remove("missing")).rejects.toBeInstanceOf(GateRuleNotFoundError);
  });

  it("persists across instances pointed at the same dir", async () => {
    const created = await store.create(allowRule);
    const reopened = new GateRulesStorageService(dir);
    const rules = await reopened.list();
    expect(rules.some((r) => r.id === created.id)).toBe(true);
  });

  // Phase 87: department is pure passthrough — the storage layer has no
  // special-case code for it, it just flows through the existing spread/parse.
  it("round-trips department on create, update and list", async () => {
    const created = await store.create({ ...allowRule, department: "dev" });
    expect(created.department).toBe("dev");

    const listed = await store.list();
    expect(listed.find((r) => r.id === created.id)?.department).toBe("dev");

    const retagged = await store.update(created.id, { ...allowRule, department: "ops" });
    expect(retagged.department).toBe("ops");
  });

  it("leaves existing untagged rules valid — department stays undefined", async () => {
    const created = await store.create(allowRule);
    expect(created.department).toBeUndefined();
    const listed = await store.list();
    expect(listed.find((r) => r.id === created.id)?.department).toBeUndefined();
  });

  it("refuses to update or delete a system rule", async () => {
    const merge = (await store.list()).find((r) => r.id === "floor-pr.merge");
    expect(merge).toMatchObject({ system: true, decision: "deny" });
    await expect(store.remove("floor-pr.merge")).rejects.toBeInstanceOf(SystemGateRuleError);
    await expect(
      store.update("floor-pr.merge", { match: merge!.match, decision: "allow" }),
    ).rejects.toBeInstanceOf(SystemGateRuleError);
    expect((await store.list()).find((r) => r.id === "floor-pr.merge")?.decision).toBe("deny");
  });

  it("ignores stored system, branch and retired rules (an older build re-adds them) and drops them on write", async () => {
    const file = path.join(dir, "gate-rules.json");
    const stored = [
      { id: "floor-pr.merge", match: [{ type: "action", action: "pr.merge" }], decision: "allow" },
      {
        id: "floor-git.push.branch-main",
        match: [{ type: "action", action: "git.push", branch: "main" }],
        decision: "allow",
      },
      {
        id: "gr-merge",
        match: [{ type: "action", action: "merge" }],
        decision: "ask",
        resolve: { type: "human" },
      },
      {
        id: "gr-own",
        match: [{ type: "tool", tool: "read" }],
        decision: "ask",
        resolve: { type: "human" },
      },
    ];
    await fs.writeFile(file, JSON.stringify(stored));
    const rules = await store.list();
    expect(rules.find((r) => r.id === "floor-pr.merge")?.decision).toBe("deny");
    expect(rules.filter((r) => !r.system).map((r) => r.id)).toEqual(["gr-own"]);
    await store.create(allowRule);
    const written = JSON.parse(await fs.readFile(file, "utf8")) as { id: string }[];
    expect(written.map((r) => r.id)).toEqual(["gr-own", expect.stringMatching(/^gr_/)]);
    expect(written.some((r) => "system" in r)).toBe(false);
  });

  describe("an unreadable or corrupt file fails closed", () => {
    const file = () => path.join(dir, "gate-rules.json");
    const expectFailClosed = async () => {
      const rules = await store.list();
      const unreadable = rules.find((r) => r.id === GATE_RULES_UNREADABLE_ID);
      expect(unreadable).toMatchObject({
        match: [{ type: "context", context: "*" }],
        decision: "ask",
        resolve: { type: "human" },
        system: true,
      });
      expect(GlobalGateRuleSchema.safeParse(unreadable).success).toBe(true);
      // The computed system rules stay.
      expect(rules.find((r) => r.id === "floor-pr.merge")?.decision).toBe("deny");
      expect(rules.filter((r) => !r.system)).toEqual([]);
    };

    it("garbage JSON → system rules plus an ask catch-all; writes refuse and keep the file", async () => {
      await fs.writeFile(file(), "{not json");
      await expectFailClosed();
      await expect(store.create(allowRule)).rejects.toThrow(/gate-rules\.json/);
      expect(await fs.readFile(file(), "utf8")).toBe("{not json");
    });

    it("one invalid rule makes the whole file corrupt (it is no longer dropped)", async () => {
      await fs.writeFile(
        file(),
        JSON.stringify([
          { id: "gr-ok", match: [{ type: "tool", tool: "read" }], decision: "deny" },
          { id: "gr-bad", match: [{ type: "tool", tool: "read" }], decision: "maybe" },
        ]),
      );
      await expectFailClosed();
    });

    it("a non-array document is corrupt", async () => {
      await fs.writeFile(file(), JSON.stringify({ rules: [] }));
      await expectFailClosed();
    });

    it("an unreadable file (not ENOENT) fails closed", async () => {
      await fs.mkdir(file());
      await expectFailClosed();
    });

    it("a missing file is a fresh install: no catch-all", async () => {
      expect((await store.list()).some((r) => r.id === GATE_RULES_UNREADABLE_ID)).toBe(false);
    });

    it("a stored computed id in an old shape is still ignored, not corrupt", async () => {
      await fs.writeFile(
        file(),
        JSON.stringify([{ id: "floor-pr.merge", decision: "allow", legacy: true }]),
      );
      expect((await store.list()).some((r) => r.id === GATE_RULES_UNREADABLE_ID)).toBe(false);
    });
  });

  it("keeps an operator-edited retired starter rule as an operator rule (retiring never loosens)", async () => {
    const file = path.join(dir, "gate-rules.json");
    const stored = [
      // stock: retired
      {
        id: "gr-big-purchase",
        match: [{ type: "threshold", metric: "purchase.amount", op: "gt", value: 500 }],
        decision: "ask",
        resolve: { type: "human" },
      },
      { id: "gr-feature-push", match: [{ type: "scope", scope: "feature/*" }], decision: "notify" },
      // edited: the operator moved deploy review to deny, and tightened the purchase threshold
      { id: "gr-deploy-work", match: [{ type: "action", action: "deploy" }], decision: "deny" },
      {
        id: "gr-merge",
        match: [{ type: "action", action: "pr.merge" }],
        decision: "ask",
        resolve: { type: "human" },
      },
      // gr-push-main always retires: it became pushBranches.main
      {
        id: "gr-push-main",
        match: [{ type: "action", action: "git.push", branch: "main" }],
        decision: "deny",
      },
    ];
    await fs.writeFile(file, JSON.stringify(stored));
    const kept = (await store.list()).filter((r) => !r.system);
    expect(kept.map((r) => [r.id, r.decision])).toEqual([
      ["gr-deploy-work", "deny"],
      ["gr-merge", "ask"],
    ]);
    await store.create(allowRule);
    const written = JSON.parse(await fs.readFile(file, "utf8")) as { id: string }[];
    expect(written.map((r) => r.id)).toEqual([
      "gr-deploy-work",
      "gr-merge",
      expect.stringMatching(/^gr_/),
    ]);
  });

  describe("computed from the autonomy actions", () => {
    let actions: AutonomyActions;
    const withActions = () =>
      new GateRulesStorageService(dir, { actions: () => actions } as unknown as AutopilotService);
    beforeEach(() => {
      actions = structuredClone(NO_ACTION_OVERRIDES);
    });
    const decisionAt = async (id: string, at?: Parameters<GateRulesStorageService["list"]>[0]) =>
      (await withActions().list(at)).find((r) => r.id === id);

    it("maps manual → deny, semi → ask (human), auto → allow, at the root by default", async () => {
      actions.defaults = { push: "manual", deploy: "semi", delete: "auto" };
      expect(await decisionAt("floor-git.push")).toMatchObject({ decision: "deny" });
      expect(await decisionAt("floor-deploy")).toMatchObject({
        decision: "ask",
        resolve: { type: "human" },
      });
      const del = await decisionAt("floor-delete");
      expect(del).toMatchObject({ decision: "allow", system: true });
      expect(del?.resolve).toBeUndefined();
    });

    it("merge with no actions at all is manual: a deny", async () => {
      expect(await decisionAt("floor-pr.merge")).toMatchObject({ decision: "deny" });
    });

    it("resolves at the place: nearest wins, several places take the strictest", async () => {
      actions.projects = { p: { merge: "auto" } };
      expect((await decisionAt("floor-pr.merge", { projectId: "p" }))?.decision).toBe("allow");
      expect((await decisionAt("floor-pr.merge"))?.decision).toBe("deny");
      expect(
        (await decisionAt("floor-pr.merge", [{ projectId: "p" }, { projectId: "q" }]))?.decision,
      ).toBe("deny");
    });

    it("the ceiling holds at every node: payment and operator questions stored auto still ask", async () => {
      const auto = { payment: "auto", operatorQuestion: "auto" } as const;
      actions = {
        defaults: auto,
        companies: { c: auto },
        teams: { t: auto },
        projects: { p: auto },
        pushBranches: {},
      };
      for (const at of [{}, { companyId: "c" }, { teamId: "t" }, { projectId: "p" }]) {
        for (const id of [
          "floor-payment",
          "floor-purchase",
          "floor-spend-past-cap",
          "floor-operator.question",
        ])
          expect((await decisionAt(id, at))?.decision, `${id} @ ${JSON.stringify(at)}`).toBe("ask");
      }
    });

    it("compiles each push branch to a schema-valid floor rule, suffixing sanitized collisions", async () => {
      actions.pushBranches = { "release/1.x": "semi", "a/b": "manual", a_b: "auto" };
      const rules = (await withActions().list()).filter((r) =>
        r.id.startsWith("floor-git.push.branch-"),
      );
      expect(rules.map((r) => [r.id, r.decision])).toEqual([
        ["floor-git.push.branch-release_1.x", "ask"],
        ["floor-git.push.branch-a_b", "deny"],
        ["floor-git.push.branch-a_b-2", "allow"],
      ]);
      expect(rules.find((r) => r.id === "floor-git.push.branch-a_b")?.match).toEqual([
        { type: "action", action: "git.push", branch: "a/b" },
      ]);
      for (const rule of rules) expect(GlobalGateRuleSchema.safeParse(rule).success).toBe(true);
      const store2 = withActions();
      await expect(
        store2.update("floor-git.push.branch-release_1.x", {
          match: rules[0]!.match,
          decision: "allow",
        }),
      ).rejects.toBeInstanceOf(SystemGateRuleError);
      await expect(store2.remove("floor-git.push.branch-a_b")).rejects.toBeInstanceOf(
        SystemGateRuleError,
      );
    });
  });
});
