import { describe, expect, it } from "vitest";
import {
  ActivityEntrySchema,
  ActivityKindSchema,
  ActivityRefsSchema,
  ActivityViewSchema,
  DEFAULT_ACTIVITY_VIEW,
  activityContract,
} from "../index";

describe("activityContract", () => {
  it("exposes a single read-only route under /api/activity", () => {
    expect(activityContract.listActivity.path).toBe("/api/activity");
    expect(activityContract.listActivity.method).toBe("GET");
    const methods = Object.values(activityContract).map((r) => r.method);
    expect(methods.every((m) => m === "GET")).toBe(true);
  });
});

describe("ActivityEntrySchema summaryKey", () => {
  const base = {
    id: "a1",
    at: "2026-12-17T08:00:00.000Z",
    kind: "download-batch",
    summary: "started downloading 2 file(s)",
    refs: {},
  };
  it("keeps the English summary and takes an optional code with simple params", () => {
    expect(ActivityEntrySchema.safeParse(base).success).toBe(true);
    const keyed = { ...base, summaryKey: "downloads.started", summaryParams: { count: 2, a: "x" } };
    expect(ActivityEntrySchema.parse(keyed)).toEqual(keyed);
  });
  it("refuses a code that is not a plain dotted identifier, and structured params", () => {
    for (const summaryKey of ["", "Downloads.started", "a b", "a..b", "x".repeat(101)])
      expect(ActivityEntrySchema.safeParse({ ...base, summaryKey }).success, summaryKey).toBe(
        false,
      );
    expect(
      ActivityEntrySchema.safeParse({ ...base, summaryKey: "a.b", summaryParams: { n: {} } })
        .success,
    ).toBe(false);
  });
});

describe("ActivityRefsSchema (Law 4: closed)", () => {
  it("accepts the known refs", () => {
    expect(
      ActivityRefsSchema.safeParse({ taskId: "t1", runRef: "r1", decision: "ask" }).success,
    ).toBe(true);
  });

  it("rejects an unknown ref key (no payload smuggling)", () => {
    expect(ActivityRefsSchema.safeParse({ forceApprove: "yes" }).success).toBe(false);
    expect(ActivityRefsSchema.safeParse({ tier: "1" }).success).toBe(false);
  });

  it("accepts the Phase 8 projectId ref (attribution, not authz)", () => {
    expect(ActivityRefsSchema.safeParse({ projectId: "alpha" }).success).toBe(true);
  });

  it("accepts the F2c department ref, and still rejects an unknown key alongside it", () => {
    expect(ActivityRefsSchema.safeParse({ taskId: "t1", department: "dev" }).success).toBe(true);
    expect(ActivityRefsSchema.safeParse({ department: "dev", forceApprove: "yes" }).success).toBe(
      false,
    );
    expect(ActivityRefsSchema.safeParse({ department: "Not A Department" }).success).toBe(false);
  });
});

describe("ActivityEntrySchema", () => {
  const base = {
    id: "act_1",
    at: "2026-06-12T07:00:00.000Z",
    kind: "task-created" as const,
    summary: "created a task",
    refs: {},
  };

  it("accepts a well-formed entry", () => {
    expect(ActivityEntrySchema.safeParse(base).success).toBe(true);
  });

  it("accepts a Phase 45 stage-verdict entry", () => {
    expect(
      ActivityEntrySchema.safeParse({
        ...base,
        kind: "stage-verdict",
        summary: 'qualify "review" → gap',
        refs: { workflowId: "delivery", status: "gap" },
      }).success,
    ).toBe(true);
    expect(ActivityKindSchema.options).toContain("stage-verdict");
  });

  it("rejects an unknown kind (closed enum)", () => {
    expect(ActivityEntrySchema.safeParse({ ...base, kind: "made-up" }).success).toBe(false);
  });

  it("accepts an NS2 F7b-2 merge-completed entry", () => {
    expect(
      ActivityEntrySchema.safeParse({
        ...base,
        kind: "merge-completed",
        summary: "merged PR #42 (sha abc123)",
        refs: { projectId: "acme", itemId: "pr-42" },
      }).success,
    ).toBe(true);
    expect(ActivityKindSchema.options).toContain("merge-completed");
  });

  it("accepts a per-file download problem entry", () => {
    for (const [summaryKey, status] of [
      ["downloads.itemFailed", "failed"],
      ["downloads.itemNeedsOperator", "needs-operator"],
    ])
      expect(
        ActivityEntrySchema.safeParse({
          ...base,
          kind: "download-batch",
          summary: "download failed: a.bin: gone",
          summaryKey,
          summaryParams: { name: "a.bin", message: "gone", reason: "not-found" },
          refs: { runRef: "dl_1", itemId: "1", action: "downloads.item", status },
        }).success,
      ).toBe(true);
  });

  it("still parses a legacy post-merge-outcome entry (historic logs)", () => {
    expect(
      ActivityEntrySchema.safeParse({
        ...base,
        kind: "post-merge-outcome",
        summary: "post-merge CI red on PR #42 — fix task dispatched",
        refs: { projectId: "acme", itemId: "pr-42", status: "red", taskId: "task_1" },
      }).success,
    ).toBe(true);
    expect(ActivityKindSchema.options).toContain("post-merge-outcome");
  });

  it("accepts the self-api-write kind (chat self-API Tier-2 write)", () => {
    expect(
      ActivityEntrySchema.safeParse({
        ...base,
        kind: "self-api-write",
        refs: { action: "integrations.updateIntegration", integrationId: "cms4-jira" },
      }).success,
    ).toBe(true);
  });

  it("accepts the self-api-write-failed kind", () => {
    expect(
      ActivityEntrySchema.safeParse({
        ...base,
        kind: "self-api-write-failed",
        refs: { action: "workflows.updateWorkflow", approvalId: "a1" },
      }).success,
    ).toBe(true);
  });

  it("enumerates the whole accountability vocabulary", () => {
    expect(ActivityKindSchema.options).toContain("gate-decision");
    expect(ActivityKindSchema.options).toContain("briefing-generated");
    expect(ActivityKindSchema.options).toContain("channel-reply");
    expect(ActivityKindSchema.options).toContain("task-held");
    expect(ActivityKindSchema.options).toContain("task-queued");
  });
});

describe("ActivityViewSchema", () => {
  it("a view stored before the loops group existed still parses (loops defaults to visible)", () => {
    const older: Record<string, string> = { ...DEFAULT_ACTIVITY_VIEW, tasks: "hidden" };
    for (const k of ["loops", "goals", "errors"]) delete older[k];
    const parsed = ActivityViewSchema.parse(older);
    expect(parsed.loops).toBe("visible");
    expect(parsed.goals).toBe("visible");
    expect(parsed.tasks).toBe("hidden");
  });
});
