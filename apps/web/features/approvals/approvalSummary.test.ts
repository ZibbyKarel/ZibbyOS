import { describe, expect, it } from "vitest";
import { buildApprovalSummary } from "./approvalSummary";

const base = {
  kind: "machine",
  action: "do.it",
  risk: "low",
  runId: "run-1",
} as const;
const ids = (cells: { id: string }[]) => cells.map((c) => c.id);

describe("buildApprovalSummary", () => {
  it("a bare approval has only action and severity", () => {
    expect(ids(buildApprovalSummary({ approval: base }))).toEqual(["action", "severity"]);
  });

  it("puts a PR source url in the pr cell", () => {
    const url = "https://github.com/acme/app/pull/42";
    const cells = buildApprovalSummary({
      approval: { ...base, kind: "pr-review", sourceUrl: url },
    });
    expect(cells).toContainEqual({ id: "pr", label: "#42", url });
  });

  it("puts a Jira source url in the issue cell, not pr", () => {
    const url = "https://x.atlassian.net/browse/ABC-7";
    const cells = buildApprovalSummary({ approval: { ...base, kind: "channel", sourceUrl: url } });
    expect(cells).toContainEqual({ id: "issue", label: "ABC-7", url });
    expect(ids(cells)).not.toContain("pr");
  });

  it("adds pr, artifacts and run from the run", () => {
    const cells = buildApprovalSummary({
      approval: { ...base, kind: "workflow-gate", department: "dev" },
      run: {
        runId: "run-1",
        prOutput: { url: "https://github.com/a/b/pull/9" },
        folderPath: "/tmp/r",
      },
      runHref: "/activity/runs/run-1",
    });
    expect(ids(cells)).toEqual(["action", "severity", "department", "pr", "artifacts", "run"]);
  });

  it("falls back to the task's prReview and ignores non-run hrefs", () => {
    const cells = buildApprovalSummary({
      approval: base,
      task: { prReview: { url: "https://gitlab.com/a/b/-/merge_requests/3" } },
      runHref: "/work/tasks/run-1",
    });
    expect(cells).toContainEqual({
      id: "pr",
      label: "#3",
      url: "https://gitlab.com/a/b/-/merge_requests/3",
    });
    expect(ids(cells)).not.toContain("run");
  });

  it("leaves a download batch's folder to its own UI", () => {
    const cells = buildApprovalSummary({
      approval: { ...base, kind: "download-batch" },
      run: { runId: "run-1", folderPath: "/tmp/r" },
    });
    expect(ids(cells)).not.toContain("artifacts");
  });
});
