import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  type AutonomyActions,
  GlobalGateRuleSchema,
  NO_ACTION_OVERRIDES,
  SYSTEM_RULES,
} from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AutopilotService } from "../autopilot/autopilot.service";
import { GateRulesStorageService } from "./gate-rules.storage.service";

describe("GateRulesStorageService", () => {
  let dir: string;
  let store: GateRulesStorageService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "gate-rules-"));
    store = new GateRulesStorageService();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("serves exactly the computed system rules, all flagged system", async () => {
    const rules = await store.list();
    expect(rules.map((r) => r.id)).toEqual(SYSTEM_RULES.map((r) => r.id));
    expect(rules.every((r) => r.system)).toBe(true);
  });

  it("has no write API: rules are not stored or editable", () => {
    for (const method of ["create", "update", "remove"]) expect(store).not.toHaveProperty(method);
  });

  describe("computed from the autonomy actions", () => {
    let actions: AutonomyActions;
    const withActions = () =>
      new GateRulesStorageService({ actions: () => actions } as unknown as AutopilotService);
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
    });
  });
});
