import { describe, expect, it } from "vitest";
import type { RoadmapItem, RoadmapItemLifecycle } from "./roadmap-item.schema";
import { isBlocked, isGated, readiness, stackParent } from "./roadmap-readiness";

const NOW = "2026-07-28T00:00:00.000Z";

function item(overrides: Partial<RoadmapItem> & { id: string }): RoadmapItem {
  return {
    projectId: "proj",
    level: "task",
    name: overrides.id,
    description: "",
    source: { kind: "manual" },
    attachments: [],
    dependsOn: [],
    dependsOnFromSource: [],
    lifecycle: "todo",
    runs: [],
    // `.default([])` in the schema makes this optional on INPUT but guaranteed on
    // OUTPUT, and this helper returns the output type — see docs/api/roadmap.md.
    syncNotes: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function storeOf(items: RoadmapItem[]): (id: string) => RoadmapItem | undefined {
  const byId = new Map(items.map((i) => [i.id, i]));
  return (id: string) => byId.get(id);
}

function withLifecycle(
  id: string,
  lifecycle: RoadmapItemLifecycle,
  extra: Partial<RoadmapItem> = {},
) {
  return item({ id, lifecycle, ...extra });
}

describe("isBlocked", () => {
  it("is false with no dependencies", () => {
    const a = item({ id: "a" });
    expect(isBlocked(a, storeOf([a]))).toBe(false);
  });

  it("is true when a dependency is not done", () => {
    const a = item({ id: "a", dependsOn: ["b"] });
    const b = withLifecycle("b", "todo");
    expect(isBlocked(a, storeOf([a, b]))).toBe(true);
  });

  it("is false when every dependency is done", () => {
    const a = item({ id: "a", dependsOn: ["b"] });
    const b = withLifecycle("b", "done");
    expect(isBlocked(a, storeOf([a, b]))).toBe(false);
  });

  it("treats a missing/dangling dependency id as blocking", () => {
    const a = item({ id: "a", dependsOn: ["ghost"] });
    expect(isBlocked(a, storeOf([a]))).toBe(true);
  });

  it("overrideBlocked short-circuits to unblocked even with an unmet dependency", () => {
    const a = item({ id: "a", dependsOn: ["b"], overrideBlocked: true });
    const b = withLifecycle("b", "todo");
    expect(isBlocked(a, storeOf([a, b]))).toBe(false);
  });

  it("follows a dependency chain — B blocked on C blocks A on B even if C is later done", () => {
    const a = item({ id: "a", dependsOn: ["b"] });
    const b = item({ id: "b", dependsOn: ["c"], lifecycle: "todo" });
    const cNotDone = withLifecycle("c", "running");
    expect(isBlocked(b, storeOf([a, b, cNotDone]))).toBe(true);

    const cDone = withLifecycle("c", "done");
    expect(isBlocked(b, storeOf([a, b, cDone]))).toBe(false);
  });
});

describe("isBlocked — what clears a blocker", () => {
  const dependent = item({ id: "a", dependsOn: ["b"] });
  const blocked = (...others: RoadmapItem[]) =>
    isBlocked(dependent, storeOf([dependent, ...others]));
  const duplicate = (id: string, of: string) =>
    withLifecycle(id, "archived", { resolution: "duplicate", duplicateOf: of });

  it("only an archived blocker carrying a resolution stops blocking", () => {
    expect(blocked(withLifecycle("b", "archived"))).toBe(true);
    expect(blocked(withLifecycle("b", "archived", { resolution: "wont-do" }))).toBe(false);
  });

  it("a duplicate of an open item still blocks", () => {
    expect(blocked(duplicate("b", "c"), withLifecycle("c", "todo"))).toBe(true);
  });

  it("a duplicate of a done or closed item does not block", () => {
    expect(blocked(duplicate("b", "c"), withLifecycle("c", "done"))).toBe(false);
    expect(
      blocked(duplicate("b", "c"), withLifecycle("c", "archived", { resolution: "wont-do" })),
    ).toBe(false);
  });

  it("a duplicate cycle blocks and terminates", () => {
    expect(blocked(duplicate("b", "c"), duplicate("c", "b"))).toBe(true);
  });

  it("a duplicate of a plain archived item, or of nothing named, still blocks", () => {
    expect(blocked(duplicate("b", "c"), withLifecycle("c", "archived"))).toBe(true);
    expect(blocked(withLifecycle("b", "archived", { resolution: "duplicate" }))).toBe(true);
  });

  it("a duplicate of a missing item blocks", () => {
    expect(blocked(duplicate("b", "ghost"))).toBe(true);
  });

  it.each(["failed", "running", "awaiting-merge"] as const)("a %s blocker still blocks", (s) => {
    expect(blocked(withLifecycle("b", s))).toBe(true);
  });
});

describe("readiness", () => {
  it("done beats blocked — a finished item stays done even with an unmet dependency", () => {
    const a = item({ id: "a", dependsOn: ["b"], lifecycle: "done" });
    const b = withLifecycle("b", "todo");
    expect(readiness(a, storeOf([a, b]))).toBe("done");
  });

  it("archived beats blocked", () => {
    const a = item({ id: "a", dependsOn: ["b"], lifecycle: "archived" });
    const b = withLifecycle("b", "todo");
    expect(readiness(a, storeOf([a, b]))).toBe("archived");
  });

  it("enqueued + blocked -> blocked", () => {
    const a = item({ id: "a", dependsOn: ["b"], lifecycle: "enqueued" });
    const b = withLifecycle("b", "todo");
    expect(readiness(a, storeOf([a, b]))).toBe("blocked");
  });

  it("enqueued + unblocked -> in-progress (already queued, about to dispatch)", () => {
    const a = item({ id: "a", dependsOn: ["b"], lifecycle: "enqueued" });
    const b = withLifecycle("b", "done");
    expect(readiness(a, storeOf([a, b]))).toBe("in-progress");
  });

  it("running and awaiting-merge -> in-progress", () => {
    const running = withLifecycle("r", "running");
    const awaitingMerge = withLifecycle("m", "awaiting-merge");
    expect(readiness(running, storeOf([running]))).toBe("in-progress");
    expect(readiness(awaitingMerge, storeOf([awaitingMerge]))).toBe("in-progress");
  });

  it("failed -> ready (never its own column, still actionable)", () => {
    const a = withLifecycle("a", "failed");
    expect(readiness(a, storeOf([a]))).toBe("ready");
  });

  it("failed still blocks a dependent (does not count as done)", () => {
    const a = item({ id: "a", dependsOn: ["b"], lifecycle: "todo" });
    const b = withLifecycle("b", "failed");
    expect(readiness(a, storeOf([a, b]))).toBe("blocked");
  });

  it("todo with no dependencies -> ready", () => {
    const a = item({ id: "a", lifecycle: "todo" });
    expect(readiness(a, storeOf([a]))).toBe("ready");
  });

  it("overrideBlocked unblocks readiness the same way it unblocks isBlocked", () => {
    const a = item({ id: "a", dependsOn: ["b"], lifecycle: "todo", overrideBlocked: true });
    const b = withLifecycle("b", "todo");
    expect(readiness(a, storeOf([a, b]))).toBe("ready");
  });

  it("maps an item worked on outside ZIBBY (external) to in-progress", () => {
    const ext = withLifecycle("ext", "external");
    expect(readiness(ext, storeOf([ext]))).toBe("in-progress");
  });

  it("triage -> ready, and it still blocks a dependent", () => {
    const proposed = withLifecycle("t", "triage");
    const dependent = item({ id: "a", dependsOn: ["t"], lifecycle: "todo" });
    expect(readiness(proposed, storeOf([proposed]))).toBe("ready");
    expect(readiness(dependent, storeOf([dependent, proposed]))).toBe("blocked");
  });
});

describe("stackParent / isGated (todo-1 stacked branches)", () => {
  const run = {
    taskId: "t",
    startedAt: NOW,
    outcome: "awaiting-merge" as const,
    prNumber: 7,
    prUrl: "https://github.com/o/r/pull/7",
    branch: "zibby/run-a",
  };
  const parent = (over: Partial<RoadmapItem> = {}, runOver: Record<string, unknown> = {}) =>
    withLifecycle("a", "awaiting-merge", { runs: [{ ...run, ...runOver }], ...over });
  const child = (over: Partial<RoadmapItem> = {}) => item({ id: "b", dependsOn: ["a"], ...over });

  it("returns the awaiting-merge parent with a branch", () => {
    const b = child();
    const get = storeOf([parent(), b]);
    expect(stackParent(b, get)?.id).toBe("a");
    expect(isGated(b, get)).toBe(false);
    expect(readiness(b, get)).toBe("ready");
  });

  it("returns undefined when the parent's run has no branch", () => {
    const b = child();
    const get = storeOf([parent({}, { branch: undefined }), b]);
    expect(stackParent(b, get)).toBeUndefined();
    expect(isGated(b, get)).toBe(true);
    expect(readiness(b, get)).toBe("blocked");
  });

  it("returns undefined when prNumber is missing", () => {
    const b = child();
    const get = storeOf([parent({}, { prNumber: undefined }), b]);
    expect(stackParent(b, get)).toBeUndefined();
    expect(isGated(b, get)).toBe(true);
    expect(readiness(b, get)).toBe("blocked");
  });

  it("returns undefined when the parent's lifecycle is running", () => {
    const b = child();
    const get = storeOf([parent({ lifecycle: "running" }), b]);
    expect(stackParent(b, get)).toBeUndefined();
    expect(isGated(b, get)).toBe(true);
    expect(readiness(b, get)).toBe("blocked");
  });

  it("returns undefined with two uncleared dependencies", () => {
    const b = child({ dependsOn: ["a", "c"] });
    const get = storeOf([parent(), withLifecycle("c", "todo"), b]);
    expect(stackParent(b, get)).toBeUndefined();
    expect(isGated(b, get)).toBe(true);
  });

  it("stacks when the other dependencies are cleared", () => {
    const b = child({ dependsOn: ["a", "d"] });
    const get = storeOf([parent(), withLifecycle("d", "done"), b]);
    expect(stackParent(b, get)?.id).toBe("a");
    expect(isGated(b, get)).toBe(false);
  });

  it("returns undefined when the parent is itself stacked", () => {
    const b = child();
    const get = storeOf([parent({}, { stackedOn: "z" }), b]);
    expect(stackParent(b, get)).toBeUndefined();
    expect(isGated(b, get)).toBe(true);
  });

  it("returns undefined for a file-output item", () => {
    const b = child({ output: { type: "file", dest: "vault", to: "notes/x.md" } });
    const get = storeOf([parent(), b]);
    expect(stackParent(b, get)).toBeUndefined();
    expect(isGated(b, get)).toBe(true);
  });

  it("returns undefined for an overrideBlocked item", () => {
    const b = child({ overrideBlocked: true });
    const get = storeOf([parent(), b]);
    expect(stackParent(b, get)).toBeUndefined();
    expect(isGated(b, get)).toBe(false);
  });

  it("returns undefined when nothing blocks", () => {
    const b = child();
    const get = storeOf([withLifecycle("a", "done"), b]);
    expect(stackParent(b, get)).toBeUndefined();
    expect(isGated(b, get)).toBe(false);
  });
});
