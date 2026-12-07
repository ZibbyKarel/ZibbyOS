import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { NO_ACTION_OVERRIDES } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AutopilotService } from "../autopilot/autopilot.service";
import { GateRulesStorageService } from "../gate-rules/gate-rules.storage.service";
import { PolicyStorageService } from "./policy.storage.service";

/**
 * The floor bucket is the untagged half of the gate-rules list (system rules + the
 * operator's own).
 */
describe("PolicyStorageService", () => {
  let dir: string;
  let catalog: GateRulesStorageService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "policy-storage-"));
    catalog = new GateRulesStorageService(dir);
    await catalog.onModuleInit();
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const decisionFor = (rules: { id: string; decision: string }[], id: string) =>
    rules.find((r) => r.id === id)?.decision;

  it("serves the system rules as locked floor rules with their defaults", async () => {
    const floor = await new PolicyStorageService(catalog).floor();
    expect(decisionFor(floor, "floor-purchase")).toBe("ask");
    expect(decisionFor(floor, "floor-pr.merge")).toBe("deny");
    expect(decisionFor(floor, "floor-deploy")).toBe("ask");
    expect(decisionFor(floor, "floor-operator.question")).toBe("ask");
    expect(decisionFor(floor, "floor-agent.delegate")).toBe("notify");
    expect(decisionFor(floor, "floor-pr.open")).toBe("notify");
    // A28 — MCP / connector calls in runs
    expect(decisionFor(floor, "floor-mcp.read")).toBe("notify");
    expect(decisionFor(floor, "floor-mcp.write")).toBe("ask");
    expect(floor.every((r) => r.locked && r.source === "system")).toBe(true);
  });

  it("includes the operator's untagged rules, but not department-tagged ones", async () => {
    const global = await catalog.create({
      match: [{ type: "action", action: "tweet" }],
      decision: "deny",
    });
    const dept = await catalog.create({
      match: [{ type: "action", action: "tweet" }],
      decision: "deny",
      department: "dev",
    });
    const ids = (await new PolicyStorageService(catalog).floor()).map((r) => r.id);
    expect(ids).toContain(global.id);
    expect(ids).not.toContain(dept.id);
  });

  it("passes the place through to the computed system rules", async () => {
    const actions = { ...structuredClone(NO_ACTION_OVERRIDES), projects: { p: { push: "auto" } } };
    const policy = new PolicyStorageService(
      new GateRulesStorageService(dir, { actions: () => actions } as unknown as AutopilotService),
    );
    expect(decisionFor(await policy.floor(), "floor-git.push")).toBe("ask");
    expect(decisionFor(await policy.floor({ projectId: "p" }), "floor-git.push")).toBe("allow");
  });
});
