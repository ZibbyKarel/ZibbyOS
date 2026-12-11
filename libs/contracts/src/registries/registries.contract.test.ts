import { describe, expect, it } from "vitest";
import { DepartmentUsageSchema, RegistryBindingsSchema, registriesContract } from "../index";

describe("registriesContract", () => {
  it("exposes a GET /api/registries/bindings route returning 200", () => {
    expect(registriesContract.getRegistryBindings.method).toBe("GET");
    expect(registriesContract.getRegistryBindings.path).toBe("/api/registries/bindings");
    expect(registriesContract.getRegistryBindings.responses).toHaveProperty("200");
  });

  it("exposes a GET /api/departments/:id/usage route returning 200", () => {
    expect(registriesContract.getDepartmentUsage.method).toBe("GET");
    expect(registriesContract.getDepartmentUsage.path).toBe("/api/departments/:id/usage");
    expect(registriesContract.getDepartmentUsage.responses).toHaveProperty("200");
  });
});

describe("DepartmentUsageSchema", () => {
  it("accepts refs with users and a targeted automation, rejects an unknown via", () => {
    const ok = {
      skills: [{ id: "tdd", agentIds: ["dev-1"], workflowIds: ["ship"] }],
      mcp: [{ id: "github", agentIds: ["dev-1"], workflowIds: [] }],
      automations: [{ id: "a1", enabled: true, via: "agent", targetId: "dev-1" }],
    };
    expect(DepartmentUsageSchema.safeParse(ok).success).toBe(true);
    const bad = { ...ok, automations: [{ id: "a1", enabled: true, via: "loop", targetId: "x" }] };
    expect(DepartmentUsageSchema.safeParse(bad).success).toBe(false);
  });
});

describe("RegistryBindingsSchema", () => {
  it("accepts a well-formed payload with per-id department lists", () => {
    const parsed = RegistryBindingsSchema.safeParse({
      skills: { "code-review": ["dev", "qa"] },
      mcp: { github: ["dev"] },
      hooks: {},
      commands: { orchestrate: [] },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects an unknown department id", () => {
    const parsed = RegistryBindingsSchema.safeParse({
      skills: { x: ["Not A Department"] },
      mcp: {},
      hooks: {},
      commands: {},
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects a missing kind", () => {
    const parsed = RegistryBindingsSchema.safeParse({ skills: {}, mcp: {}, hooks: {} });
    expect(parsed.success).toBe(false);
  });
});
