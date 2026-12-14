import { describe, expect, it, vi } from "vitest";
import type { Integration } from "@zibby/contracts";
import { JiraIssueFlowService } from "./jira-issue-flow.service";

const jiraIntegration: Integration = {
  id: "acme-jira",
  kind: "jira",
  enabled: true,
  config: {
    kind: "jira",
    baseUrl: "https://acme.atlassian.net",
    email: "me@acme.com",
    projectKey: "BUG",
  },
  status: "connected",
  hasCredentials: true,
};

function build(
  over: {
    integration?: Integration | null;
    creds?: unknown;
    decision?: string;
    gateThrows?: boolean;
  } = {},
) {
  const approvals = {
    register: vi.fn(),
    requestApproval: vi.fn(async (input: { runId: string }) => ({ id: `ap-${input.runId}` })),
  };
  const integrations = {
    get: vi.fn(async (id: string) => {
      const i = over.integration === undefined ? jiraIntegration : over.integration;
      if (!i) throw new IntegrationNotFound(id);
      return i;
    }),
  };
  const credentials = {
    read: vi.fn(async () => (over.creds === undefined ? { token: "tok" } : over.creds)),
  };
  const activity = { record: vi.fn().mockResolvedValue(undefined) };
  const adapter = { createIssue: vi.fn(async () => "BUG-9") };
  const logger = { child: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) };
  const gates = {
    evaluateAt: vi.fn(async () => {
      if (over.gateThrows) throw new Error("policy unreadable");
      return { decision: over.decision ?? "ask" };
    }),
  };
  const autopilot = { actionAt: vi.fn(async () => ({ projectId: "p1" })) };
  const projects = { get: vi.fn(async () => ({ id: "p1" })) };
  const svc = new JiraIssueFlowService(
    approvals as never,
    integrations as never,
    credentials as never,
    activity as never,
    logger as never,
    adapter as never,
    over.decision || over.gateThrows ? (gates as never) : undefined,
    autopilot as never,
    projects as never,
  );
  return { svc, approvals, adapter, activity, credentials, gates, autopilot };
}

class IntegrationNotFound extends Error {
  constructor(id: string) {
    super(`Integration "${id}" not found`);
    this.name = "IntegrationNotFoundError";
  }
}

describe("JiraIssueFlowService", () => {
  it("propose parks a jira-issue approval (creates nothing yet)", async () => {
    const { svc, approvals, adapter } = build();
    const approval = await svc.propose({ integrationId: "acme-jira", summary: "Login crash" });
    expect(approvals.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "jira-issue", action: "jira.create_issue" }),
    );
    expect(approval.id).toBeDefined();
    expect(adapter.createIssue).not.toHaveBeenCalled(); // gated — nothing created on propose
  });

  it("propose carries the full description in the approval preview", async () => {
    const { svc, approvals } = build();
    await svc.propose({
      integrationId: "acme-jira",
      summary: "Login crash",
      description: "full stack",
    });
    const detail = JSON.parse(
      (approvals.requestApproval.mock.calls[0]![0] as unknown as { detail: string }).detail,
    );
    expect(detail.summary).toContain("Login crash");
    expect(detail.preview).toMatchObject({
      kind: "message",
      subject: "Login crash",
      body: "full stack",
    });
  });

  it("propose stamps the originating item's url on the approval", async () => {
    const { svc, approvals } = build();
    await svc.propose({
      integrationId: "acme-jira",
      summary: "Login crash",
      sourceUrl: "https://github.com/acme/app/issues/9",
    });
    expect(approvals.requestApproval.mock.calls[0]![0]).toMatchObject({
      sourceUrl: "https://github.com/acme/app/issues/9",
    });
  });

  it("rejects a non-jira integration", async () => {
    const slack: Integration = {
      ...jiraIntegration,
      kind: "slack",
      config: { kind: "slack", channels: [] },
    };
    const { svc } = build({ integration: slack });
    await expect(svc.propose({ integrationId: "acme-jira", summary: "x" })).rejects.toThrow(
      /not a jira integration/,
    );
  });

  it("resume creates the issue exactly once and records the approval", async () => {
    const { svc, approvals, adapter, activity } = build();
    await svc.propose({ integrationId: "acme-jira", summary: "Login crash", description: "stack" });
    const runId = approvals.requestApproval.mock.calls[0]![0].runId;
    await svc.resume(runId);
    expect(adapter.createIssue).toHaveBeenCalledWith(
      jiraIntegration,
      { token: "tok" },
      expect.objectContaining({ summary: "Login crash", description: "stack" }),
    );
    expect(activity.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "channel-approval",
        refs: expect.objectContaining({ status: "BUG-9" }),
      }),
    );
    // A second resume is a no-op (pending consumed) — no double create.
    await svc.resume(runId);
    expect(adapter.createIssue).toHaveBeenCalledTimes(1);
  });

  it("cancel drops the pending request so a later resume no-ops", async () => {
    const { svc, approvals, adapter } = build();
    await svc.propose({ integrationId: "acme-jira", summary: "x" });
    const runId = approvals.requestApproval.mock.calls[0]![0].runId;
    svc.cancel(runId);
    await svc.resume(runId);
    expect(adapter.createIssue).not.toHaveBeenCalled();
  });

  it("resume without credentials aborts without creating", async () => {
    const { svc, approvals, adapter } = build({ creds: null });
    await svc.propose({ integrationId: "acme-jira", summary: "x" });
    const runId = approvals.requestApproval.mock.calls[0]![0].runId;
    await svc.resume(runId);
    expect(adapter.createIssue).not.toHaveBeenCalled();
  });

  describe("file (the jiraIssue autonomy row)", () => {
    const req = { integrationId: "acme-jira", summary: "Login crash", projectId: "p1" };

    it("ask parks an approval", async () => {
      const { svc, approvals, adapter, gates, autopilot } = build({ decision: "ask" });
      const res = await svc.file(req);
      expect(res.outcome).toBe("parked");
      expect(approvals.requestApproval).toHaveBeenCalledTimes(1);
      expect(adapter.createIssue).not.toHaveBeenCalled();
      expect(autopilot.actionAt).toHaveBeenCalledWith("p1", { id: "p1" });
      expect(gates.evaluateAt).toHaveBeenCalledWith(
        expect.objectContaining({ action: "jira.create_issue" }),
        { projectId: "p1" },
      );
    });

    it.each(["allow", "notify"])("%s creates at once and records it", async (decision) => {
      const { svc, approvals, adapter, activity } = build({ decision });
      const res = await svc.file(req);
      expect(res).toEqual({ outcome: "created", key: "BUG-9" });
      expect(adapter.createIssue).toHaveBeenCalledTimes(1);
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect(activity.record).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "autopilot-action" }),
      );
    });

    it("deny creates nothing, parks nothing and records why", async () => {
      const { svc, approvals, adapter, activity } = build({ decision: "deny" });
      expect((await svc.file(req)).outcome).toBe("denied");
      expect(adapter.createIssue).not.toHaveBeenCalled();
      expect(approvals.requestApproval).not.toHaveBeenCalled();
      expect(activity.record).toHaveBeenCalledWith(
        expect.objectContaining({ summary: expect.stringContaining("not created") }),
      );
    });

    it("an unreadable policy fails closed to a park", async () => {
      const { svc, adapter } = build({ gateThrows: true });
      expect((await svc.file(req)).outcome).toBe("parked");
      expect(adapter.createIssue).not.toHaveBeenCalled();
    });

    it("no credentials on an allowed create falls back to a park", async () => {
      const { svc, adapter } = build({ decision: "allow", creds: null });
      expect((await svc.file(req)).outcome).toBe("parked");
      expect(adapter.createIssue).not.toHaveBeenCalled();
    });
  });
});
