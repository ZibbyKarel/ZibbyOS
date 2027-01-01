import { type ScheduledTask, ScheduledTaskSchema } from "@zibby/contracts";
import { describe, expect, it } from "vitest";
import { findPrOriginTask } from "./pr-origin";

const URL7 = "https://github.com/acme/app/pull/7";
const task = (id: string, url = URL7, over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  ...ScheduledTaskSchema.parse({
    id,
    title: "",
    text: "impl",
    status: "dispatched",
    scheduledAt: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    projectId: "acme",
    outcome: {
      status: "done",
      summary: "PR",
      finishedAt: "2026-12-01T01:00:00.000Z",
      pr: { url, additions: 1, deletions: 0 },
    },
  }),
  ...over,
});
const query = { projectId: "acme", repo: "Acme/App", number: 7 };

describe("findPrOriginTask", () => {
  it("returns the task whose PR output is this PR", () => {
    expect(findPrOriginTask([task("task_o")], query)?.id).toBe("task_o");
  });

  it("matches a GitLab merge request url", () => {
    const url = "https://gitlab.com/grp/sub/app/-/merge_requests/7";
    const found = findPrOriginTask([task("task_o", url)], { ...query, repo: "grp/sub/app" });
    expect(found?.id).toBe("task_o");
  });

  it("ignores another project, another repo and another number", () => {
    expect(findPrOriginTask([task("a", URL7, { projectId: "other" })], query)).toBeUndefined();
    const repo = task("b", "https://github.com/acme/other/pull/7");
    expect(findPrOriginTask([repo], query)).toBeUndefined();
    const number = task("c", "https://github.com/acme/app/pull/8");
    expect(findPrOriginTask([number], query)).toBeUndefined();
  });

  it("picks the newest matching task", () => {
    const newer = task("new", URL7, { createdAt: "2026-12-02T00:00:00.000Z" });
    expect(findPrOriginTask([newer, task("old")], query)?.id).toBe("new");
  });

  it("never picks a PR-action task and returns undefined for a PR no task opened", () => {
    const pass = task("pass", URL7, {
      prAddressComments: { state: "pushed" } as ScheduledTask["prAddressComments"],
    });
    expect(findPrOriginTask([pass], query)).toBeUndefined();
    expect(findPrOriginTask([], query)).toBeUndefined();
  });
});
