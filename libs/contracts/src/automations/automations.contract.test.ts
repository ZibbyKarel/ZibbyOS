import { describe, expect, it } from "vitest";
import { DeleteResponseSchema } from "../common.schema";
import {
  AutomationSchema,
  TriggerAutomationSchema,
  UpdateAutomationSchema,
  automationTakesPrompt,
  automationsContract,
} from "../index";

describe("automationsContract", () => {
  it("exposes CRUD + trigger under /api/automations", () => {
    expect(automationsContract.createAutomation.path).toBe("/api/automations");
    expect(automationsContract.triggerAutomation.path).toBe("/api/automations/:id/trigger");
    expect(automationsContract.updateAutomation.method).toBe("PATCH");
  });

  it("deleteAutomation's 200 response IS the shared DeleteResponseSchema (T11 dedup, finding #9)", () => {
    expect(automationsContract.deleteAutomation.responses[200]).toBe(DeleteResponseSchema);
  });

  it("triggerAutomation takes an optional one-off prompt (body may be absent or empty)", () => {
    expect(automationsContract.triggerAutomation.body).toBe(TriggerAutomationSchema);
    expect(TriggerAutomationSchema.parse(undefined)).toBeUndefined();
    expect(TriggerAutomationSchema.parse({})).toEqual({});
    expect(TriggerAutomationSchema.parse({ prompt: "  chci projít včerejšek " })).toEqual({
      prompt: "chci projít včerejšek",
    });
    expect(TriggerAutomationSchema.safeParse({ prompt: "x".repeat(2001) }).success).toBe(false);
  });

  it("only free-text targets take a trigger prompt", () => {
    expect(automationTakesPrompt({ type: "slack-digest" })).toBe(true);
    expect(automationTakesPrompt({ type: "briefing" })).toBe(true);
    expect(automationTakesPrompt({ type: "vault-lint" })).toBe(false);
    expect(automationTakesPrompt({ type: "vault-ingest" })).toBe(false);
    expect(automationTakesPrompt({ type: "vault-prune" })).toBe(false);
  });

  it("exposes a search route declared before the `:id` route", () => {
    expect(automationsContract.searchAutomations.method).toBe("GET");
    expect(automationsContract.searchAutomations.path).toBe("/api/automations/search");
    const keys = Object.keys(automationsContract);
    expect(keys.indexOf("searchAutomations")).toBeLessThan(keys.indexOf("getAutomation"));
  });
});

describe("automation schema — NS2 F5a security-scan target", () => {
  it("accepts a cron→security-scan automation and round-trips through AutomationSchema", () => {
    const parsed = AutomationSchema.safeParse({
      id: "security-scan",
      name: "Bezpečnostní hlídka",
      trigger: { type: "cron", expr: "0 5 * * 1" },
      target: { type: "security-scan" },
      enabled: true,
      system: true,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.target).toEqual({ type: "security-scan" });
  });
});

describe("automation schema — NS2 F5c arch-audit target", () => {
  it("accepts a cron→arch-audit automation and round-trips through AutomationSchema", () => {
    const parsed = AutomationSchema.safeParse({
      id: "arch-audit",
      name: "Noční audit kvality",
      trigger: { type: "cron", expr: "0 2 * * *" },
      target: { type: "arch-audit" },
      enabled: true,
      system: true,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.target).toEqual({ type: "arch-audit" });
  });
});

describe("automation engine override", () => {
  const base = {
    id: "nightly",
    trigger: { type: "cron", expr: "0 3 * * *" },
    target: { type: "agent", agentId: "writer" },
    enabled: true,
  };

  it("accepts engine + engineModel and rejects an unknown engine", () => {
    expect(
      AutomationSchema.parse({ ...base, engine: "opencode", engineModel: "p/m" }),
    ).toMatchObject({ engine: "opencode", engineModel: "p/m" });
    expect(AutomationSchema.safeParse({ ...base, engine: "gpt" }).success).toBe(false);
  });

  it("an update may send null to clear the override", () => {
    expect(UpdateAutomationSchema.safeParse({ engine: null, engineModel: null }).success).toBe(
      true,
    );
  });
});

describe("automation schema", () => {
  it("accepts a cron→workflow and an event→agent automation", () => {
    expect(
      AutomationSchema.safeParse({
        id: "nightly",
        trigger: { type: "cron", expr: "0 3 * * *" },
        target: { type: "workflow", workflowId: "release" },
        enabled: true,
      }).success,
    ).toBe(true);
    expect(
      AutomationSchema.safeParse({
        id: "on-push",
        trigger: { type: "event", events: ["git.push", "pr.opened"] },
        target: { type: "agent", agentId: "reviewer" },
        prompt: "review it",
        enabled: false,
      }).success,
    ).toBe(true);
  });

  it("rejects an event trigger with an unknown event or an empty list", () => {
    expect(
      AutomationSchema.safeParse({
        id: "x",
        trigger: { type: "event", events: ["not.a.real.event"] },
        target: { type: "briefing" },
        enabled: true,
      }).success,
    ).toBe(false);
    expect(
      AutomationSchema.safeParse({
        id: "y",
        trigger: { type: "event", events: [] },
        target: { type: "briefing" },
        enabled: true,
      }).success,
    ).toBe(false);
  });

  it("accepts a briefing target (no agent/workflow picker)", () => {
    expect(
      AutomationSchema.safeParse({
        id: "morning-briefing",
        trigger: { type: "cron", expr: "0 7 * * *" },
        target: { type: "briefing" },
        enabled: true,
      }).success,
    ).toBe(true);
  });

  it("F4c: accepts a self-knowledge target and round-trips it", () => {
    const parsed = AutomationSchema.safeParse({
      id: "self-knowledge-refresh",
      trigger: { type: "cron", expr: "30 3 * * *" },
      target: { type: "self-knowledge" },
      enabled: true,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.target).toEqual({ type: "self-knowledge" });
    }
  });

  it("rejects an unknown trigger or target type", () => {
    expect(
      AutomationSchema.safeParse({
        id: "x",
        trigger: { type: "interval", every: 5 },
        target: { type: "agent", agentId: "a" },
        enabled: true,
      }).success,
    ).toBe(false);
    expect(
      AutomationSchema.safeParse({
        id: "y",
        trigger: { type: "cron", expr: "0 3 * * *" },
        target: { type: "nonsense-target" },
        enabled: true,
      }).success,
    ).toBe(false);
  });

  describe("Phase 116b — the `task` (prompt automation) target", () => {
    it("accepts a bare task target (text only — classifier/orchestrator decides at fire time)", () => {
      expect(
        AutomationSchema.safeParse({
          id: "nightly-audit",
          trigger: { type: "cron", expr: "0 2 * * *" },
          target: { type: "task", text: "audit the repo for stale deps" },
          enabled: true,
        }).success,
      ).toBe(true);
    });

    it("accepts a task target carrying an explicit @-mentioned target, attachments, output and toolGrants", () => {
      expect(
        AutomationSchema.safeParse({
          id: "nightly-audit",
          trigger: { type: "cron", expr: "0 2 * * *" },
          target: {
            type: "task",
            text: "audit the repo for stale deps",
            target: { kind: "workflow", id: "code-audit", name: "Code audit" },
            attachmentSetId: "set_abc123",
            output: { type: "pr" },
            toolGrants: ["web_search"],
          },
          enabled: true,
        }).success,
      ).toBe(true);
    });

    it("accepts a signal trigger (kind, optional from + minSeverity) and approval: ask", () => {
      const parsed = AutomationSchema.safeParse({
        id: "sig",
        trigger: { type: "signal", kind: "cve", from: "sec", minSeverity: "critical" },
        target: { type: "task", text: "fix it" },
        enabled: true,
        approval: "ask",
      });
      expect(parsed.success).toBe(true);
      expect(
        AutomationSchema.safeParse({
          id: "sig",
          trigger: { type: "signal", kind: "*" },
          target: { type: "task", text: "fix it" },
          enabled: true,
        }).success,
      ).toBe(true);
    });

    it("rejects a signal trigger with an empty kind, malformed department or unknown severity", () => {
      for (const trigger of [
        { type: "signal", kind: "" },
        { type: "signal", kind: "cve", from: "Not A Dept" },
        { type: "signal", kind: "cve", minSeverity: "meh" },
      ]) {
        expect(
          AutomationSchema.safeParse({
            id: "x",
            trigger,
            target: { type: "task", text: "t" },
            enabled: true,
          }).success,
        ).toBe(false);
      }
    });

    it("rejects a task target with empty text", () => {
      expect(
        AutomationSchema.safeParse({
          id: "x",
          trigger: { type: "cron", expr: "0 2 * * *" },
          target: { type: "task", text: "" },
          enabled: true,
        }).success,
      ).toBe(false);
    });
  });
});
