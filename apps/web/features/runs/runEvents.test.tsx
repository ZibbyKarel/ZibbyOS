import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installEventSourceMock } from "../../test/eventSourceMock";
import { getApprovalsQueryKey } from "../approvals/queries/keys";
import { getWorkflowRunQueryKey } from "../workflows/queries/keys";
import { ROADMAP_ITEM_ROOT_KEY } from "../roadmap/queries/useRoadmapItemQuery";
import { getInboxItemsQueryKey } from "../inbox/queries/useInboxItemsQuery";
import { getInboxPrsQueryKey, getInboxRootKey } from "../inbox/queries/useInboxPrsQuery";
import { getCiStatusQueryKey } from "../projects/queries/keys";
import { getProjectHealthQueryKey } from "../project-health/queries/useProjectHealthQuery";
import { getScheduledTasksQueryKey } from "../tasks/queries/useScheduledTasksQuery";
import { getTaskDetailRootKey } from "../tasks/queries/useTaskQuery";
import { getActivityQueryKey } from "../activity/queries/useActivityQuery";
import { getBriefingQueryKey } from "../briefing/queries/useBriefingQuery";
import { getAutomationFiresQueryKey, getAutomationsQueryKey } from "../automations/queries";
import {
  getGoalQueryKey,
  getGoalStateQueryKey,
  getGoalTimelineQueryKey,
  getGoalsQueryKey,
} from "../goals/queries";
import { getDayOverviewQueryKey } from "../briefing/queries/useDayOverviewQuery";
import {
  getDownloadBatchQueryKey,
  getDownloadBatchesQueryKey,
  getDownloadCollectorQueryKey,
} from "../downloads/queries/keys";
import { taskRunsRootKey } from "./queries/keys";
import { getBlackboardRecordsQueryKey, getBlackboardThreadQueryKey } from "../blackboard/queries";
import { blackboardRootKey } from "../blackboard/queries/keys";

// `API_URL` gates the provider (no URL → no stream); pin it so the EventSource opens.
vi.mock("../../state/api", () => ({ API_URL: "http://localhost:3333" }));

import { EVENTS_STALE_MS, RunEventsProvider, onRunEvent, useApiUnreachable } from "./runEvents";

describe("RunEventsProvider — SSE-driven invalidation (N1)", () => {
  let mock: ReturnType<typeof installEventSourceMock>;
  let qc: QueryClient;
  let invalidate: MockInstance<QueryClient["invalidateQueries"]>;

  beforeEach(() => {
    mock = installEventSourceMock();
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    invalidate = vi.spyOn(qc, "invalidateQueries");
    render(
      <QueryClientProvider client={qc}>
        <RunEventsProvider>
          <div />
        </RunEventsProvider>
      </QueryClientProvider>,
    );
  });
  afterEach(() => {
    mock.restore();
  });

  it("opens /api/events with credentials (the instance cookie)", () => {
    expect(mock.last().url).toMatch(/\/api\/events$/);
    expect(mock.last().withCredentials).toBe(true);
  });

  describe("a downloads event", () => {
    const batch = (id: string, createdAt: string, title = id) => ({
      id,
      title,
      destination: "/Users/op/Downloads",
      createdAt,
      startedAt: null,
      approvalId: null,
      expiresAt: null,
      items: [
        {
          id: "1",
          providerId: "webshare",
          url: "https://webshare.cz/file/abc/",
          name: "a.bin",
          size: 10,
          state: "downloading",
          acceptedAt: createdAt,
          receivedBytes: 5,
          bytesPerSec: 1,
          wait: null,
          error: null,
          retries: 0,
          partPath: null,
          path: null,
          createdAt,
          updatedAt: createdAt,
          finishedAt: null,
        },
      ],
    });
    const cached = (key: readonly unknown[]) => qc.getQueryData<{ body: unknown }>(key)?.body;
    const stubBatch = (reply: () => Response) => {
      const fetchMock = vi.fn(async () => reply());
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };
    afterEach(() => vi.unstubAllGlobals());

    it("fetches that one batch and writes it into the caches, without refetching the list", async () => {
      const old = batch("b1", "2026-12-01T10:00:00.000Z", "old title");
      const other = batch("b2", "2026-12-02T10:00:00.000Z");
      qc.setQueryData(getDownloadBatchesQueryKey(), { status: 200, body: [other, old] });
      qc.setQueryData(getDownloadBatchQueryKey("b1"), { status: 200, body: old });
      const fresh = batch("b1", "2026-12-01T10:00:00.000Z", "new title");
      const fetchMock = stubBatch(() => Response.json(fresh));
      act(() => {
        mock.last().emit({ scope: "downloads", batchId: "b1" });
      });
      await vi.waitFor(() => expect(cached(getDownloadBatchesQueryKey())).toEqual([other, fresh]));
      expect(cached(getDownloadBatchQueryKey("b1"))).toEqual(fresh);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(
        /\/api\/downloads\/batches\/b1$/,
      );
      expect(invalidate).not.toHaveBeenCalledWith({ queryKey: getDownloadBatchesQueryKey() });
    });

    it("adds a batch the list did not know yet, newest first, and caches nothing else", async () => {
      const known = batch("b1", "2026-12-01T10:00:00.000Z");
      qc.setQueryData(getDownloadBatchesQueryKey(), { status: 200, body: [known] });
      const created = batch("b9", "2026-12-03T10:00:00.000Z");
      stubBatch(() => Response.json(created));
      act(() => {
        mock.last().emit({ scope: "downloads", batchId: "b9" });
      });
      await vi.waitFor(() =>
        expect(cached(getDownloadBatchesQueryKey())).toEqual([created, known]),
      );
      expect(qc.getQueryData(getDownloadBatchQueryKey("b9"))).toBeUndefined();
    });

    it("refetches the link collector on a content-free collector signal, and no batch", () => {
      const fetchMock = stubBatch(() => Response.json({}));
      act(() => {
        mock.last().emit({ scope: "downloads", collector: true });
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: getDownloadCollectorQueryKey() });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("falls back to refetching when the batch cannot be read", async () => {
      stubBatch(() => new Response("{}", { status: 500 }));
      act(() => {
        mock.last().emit({ scope: "downloads", batchId: "b1" });
      });
      await vi.waitFor(() => {
        expect(invalidate).toHaveBeenCalledWith({ queryKey: getDownloadBatchesQueryKey() });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: getDownloadBatchQueryKey("b1") });
      });
    });
  });

  it("an automation-fires event refreshes the automations list and that automation's fires (todo-4)", () => {
    act(() => {
      mock
        .last()
        .emit({ scope: "automation-fires", automationId: "a", fireId: "f", status: "done" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getAutomationsQueryKey() });
    // The fires key sits under the `["automations"]` prefix, so the one call covers it.
    expect(getAutomationFiresQueryKey("a").slice(0, 1)).toEqual(getAutomationsQueryKey());
  });

  it("a goals event refreshes every goals query (list, detail, state, timeline)", () => {
    act(() => {
      mock.last().emit({ scope: "goals", goalId: "g" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getGoalsQueryKey() });
    expect(getGoalStateQueryKey("g").slice(0, 1)).toEqual(getGoalsQueryKey());
    expect(getGoalQueryKey("g").slice(0, 1)).toEqual(getGoalsQueryKey());
    expect(getGoalTimelineQueryKey("g").slice(0, 1)).toEqual(getGoalsQueryKey());
  });

  it("a goals event refreshes today's overview, which summarizes the goals", () => {
    act(() => {
      mock.last().emit({ scope: "goals", goalId: "g" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getDayOverviewQueryKey() });
  });

  it("a blackboard event refreshes the board and any open thread", () => {
    act(() => {
      mock.last().emit({ scope: "blackboard" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: blackboardRootKey });
    expect(getBlackboardRecordsQueryKey("p").slice(0, 1)).toEqual(blackboardRootKey);
    expect(getBlackboardThreadQueryKey("t").slice(0, 1)).toEqual(blackboardRootKey);
  });

  it("an ai-engine-switch event invalidates the system prefix", () => {
    act(() => {
      mock.last().emit({ scope: "ai-engine-switch" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["system"] });
  });

  it("an approval-* activity event refreshes the pending approvals queue", () => {
    // An approval born OUTSIDE a run transition (a task held on budget) announces
    // itself only as `approval-requested` activity — without this the gate would
    // wait for the fallback poll.
    act(() => {
      mock.last().emit({ scope: "activity", kind: "approval-requested", at: "2026-07-01" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getApprovalsQueryKey() });
  });

  it("an approval-requested activity event invalidates the run feed and tasks", () => {
    // The run's `done` event lands before the task parks; the awaiting-approval
    // overlay exists only once the approval does, so this is the refetch that shows it.
    act(() => {
      mock.last().emit({ scope: "activity", kind: "approval-requested", at: "2026-11-05" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getApprovalsQueryKey() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskRunsRootKey });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getScheduledTasksQueryKey() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getTaskDetailRootKey() });
  });

  it("a non-approval activity event leaves the approvals queue alone", () => {
    act(() => {
      mock.last().emit({ scope: "activity", kind: "task-created", at: "2026-07-01" });
    });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: getApprovalsQueryKey() });
  });

  it("a monitor-alert activity event refreshes the CI status chip family (N4b)", () => {
    act(() => {
      mock.last().emit({ scope: "activity", kind: "monitor-alert", at: "2026-07-02" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getCiStatusQueryKey() });
  });

  it.each(["project-health-down", "project-health-recovered"])(
    "a %s activity event refreshes the project health status",
    (kind) => {
      act(() => {
        mock.last().emit({ scope: "activity", kind, at: "2026-10-24" });
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: getProjectHealthQueryKey() });
    },
  );

  it("an inbox-refresh activity kind (a task finished) refreshes the inbox PRs and issues", () => {
    act(() => {
      mock.last().emit({ scope: "activity", kind: "task-outcome", at: "2026-10-16" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getInboxPrsQueryKey() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getInboxItemsQueryKey() });
  });

  // todo-16: a gated run's view status is derived from its task (gate stamp, outcome). The
  // final `task-outcome` (rebase pushed) must refetch BOTH run feeds, or the live feed keeps
  // "waiting for you" while the archive already lists the run as done.
  it.each(["task-outcome", "task-dispatched", "task-held"])(
    "a %s activity event refreshes the run feeds and tasks",
    (kind) => {
      act(() => {
        mock.last().emit({ scope: "activity", kind, at: "2026-11-10" });
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: taskRunsRootKey });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: getScheduledTasksQueryKey() });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: getTaskDetailRootKey() });
    },
  );

  it("a ticket outcome refetches the open ticket page", () => {
    act(() => {
      mock.last().emit({ scope: "activity", kind: "roadmap-item-outcome", at: "2026-10-16" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ROADMAP_ITEM_ROOT_KEY });
  });

  it("other activity leaves the inbox alone", () => {
    act(() => {
      mock.last().emit({ scope: "activity", kind: "task-created", at: "2026-10-16" });
    });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: getInboxPrsQueryKey() });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: getInboxItemsQueryKey() });
  });

  it("an awaiting-approval run transition refreshes the approvals queue (existing path)", () => {
    act(() => {
      mock.last().emit({ scope: "agent-runs", runId: "writer_1", status: "awaiting-approval" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getApprovalsQueryKey() });
  });

  it("an agent-runs event with a runId invalidates the single-run aggregate too (Fáze 14.4 — the chat run card reads it for agent runs, not just workflow)", () => {
    act(() => {
      mock.last().emit({ scope: "agent-runs", runId: "writer_1", status: "running" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getWorkflowRunQueryKey("writer_1") });
  });

  it("a workflow-runs event refreshes the single-run aggregate", () => {
    act(() => {
      mock.last().emit({ scope: "workflow-runs", runId: "delivery_1", status: "done" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getWorkflowRunQueryKey("delivery_1") });
  });

  // todo-17: a decision settled server-side (gate stamp discarded / push done) — the
  // `approval-*` activity fired before the runner acted, so this is the refetch that sticks.
  it("a settled approval decision refreshes the run feeds, approvals and tasks", () => {
    act(() => {
      mock.last().emit({ scope: "approvals", approvalId: "a1", kind: "agent", status: "rejected" });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskRunsRootKey });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getApprovalsQueryKey() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getScheduledTasksQueryKey() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getTaskDetailRootKey() });
  });

  // todo-2: a PR gate decision changes the PR's chip, checks, threads — the whole inbox family
  // (list, threads, diff) refetches once the post / push actually happened.
  it("a settled pr-* decision refreshes the whole inbox family", () => {
    act(() => {
      mock.last().emit({
        scope: "approvals",
        approvalId: "a1",
        kind: "pr-address-comments",
        status: "approved",
      });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: getInboxRootKey() });
  });

  it("a settled non-PR decision leaves the inbox alone", () => {
    act(() => {
      mock.last().emit({ scope: "approvals", approvalId: "a1", kind: "agent", status: "approved" });
    });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: getInboxRootKey() });
  });

  it("a stream reopening after a drop refetches the run/approval/task state; the first open does not", () => {
    act(() => mock.last().emitOpen());
    expect(invalidate).not.toHaveBeenCalled();
    act(() => mock.last().emitError());
    act(() => mock.last().emitOpen());
    for (const queryKey of [
      taskRunsRootKey,
      getApprovalsQueryKey(),
      getScheduledTasksQueryKey(),
      getTaskDetailRootKey(),
      getActivityQueryKey(),
      getBriefingQueryKey(),
      getGoalsQueryKey(),
    ])
      expect(invalidate).toHaveBeenCalledWith({ queryKey });
    // Never a blanket refetch: the PR inbox hits GitHub and polls on its own (15 min).
    expect(invalidate).not.toHaveBeenCalledWith();
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: getInboxPrsQueryKey() });
  });

  // Phase 89: the plain subscribe API the department web's particle layer rides.
  describe("onRunEvent (Phase 89 subscribe API)", () => {
    it("delivers a parsed event to every subscribed listener", () => {
      const listener = vi.fn();
      const unsubscribe = onRunEvent(listener);
      act(() => {
        mock.last().emit({ scope: "workflow-runs", runId: "delivery_1", status: "running" });
      });
      expect(listener).toHaveBeenCalledWith({
        scope: "workflow-runs",
        runId: "delivery_1",
        status: "running",
      });
      unsubscribe();
    });

    it("delivers events of every scope, unfiltered (consumers decide what's actionable)", () => {
      const listener = vi.fn();
      const unsubscribe = onRunEvent(listener);
      act(() => {
        mock.last().emit({ scope: "activity", kind: "task-created", at: "2026-07-01" });
      });
      expect(listener).toHaveBeenCalledTimes(1);
      unsubscribe();
    });

    it("unsubscribe stops delivery — no leak across unmount", () => {
      const listener = vi.fn();
      const unsubscribe = onRunEvent(listener);
      unsubscribe();
      act(() => {
        mock.last().emit({ scope: "workflow-runs", runId: "delivery_1", status: "done" });
      });
      expect(listener).not.toHaveBeenCalled();
    });

    it("subscribing does not change the provider's own invalidation behavior (no regression)", () => {
      const unsubscribe = onRunEvent(vi.fn());
      act(() => {
        mock.last().emit({ scope: "workflow-runs", runId: "delivery_1", status: "done" });
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: getWorkflowRunQueryKey("delivery_1") });
      unsubscribe();
    });

    it("a listener that throws doesn't stop the provider's own invalidation", () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      const unsubscribe = onRunEvent(() => {
        throw new Error("boom");
      });
      act(() => {
        mock.last().emit({ scope: "agent-runs", runId: "writer_1", status: "awaiting-approval" });
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: getApprovalsQueryKey() });
      unsubscribe();
      consoleError.mockRestore();
    });
  });
});

describe("stale stream watchdog", () => {
  let mock: ReturnType<typeof installEventSourceMock>;
  let qc: QueryClient;

  function Probe() {
    return <span data-testid="probe">{useApiUnreachable() ? "down" : "up"}</span>;
  }
  const mount = () =>
    render(
      <QueryClientProvider client={qc}>
        <RunEventsProvider>
          <Probe />
        </RunEventsProvider>
      </QueryClientProvider>,
    );
  const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  beforeEach(() => {
    vi.useFakeTimers();
    mock = installEventSourceMock();
    qc = new QueryClient();
  });
  afterEach(() => {
    mock.restore();
    vi.useRealTimers();
  });

  it("goes down after 60 s without traffic, closes the stream and opens a new one", () => {
    const view = mount();
    act(() => mock.last().emitOpen());
    advance(EVENTS_STALE_MS);
    expect(mock.instances()).toHaveLength(2);
    expect(mock.instances()[0]?.closed).toBe(true);
    expect(view.getByTestId("probe")).toHaveTextContent("down");
    act(() => mock.last().emitOpen());
    expect(view.getByTestId("probe")).toHaveTextContent("up");
  });

  it.each([
    ["a ping", () => mock.last().emitNamed("ping")],
    ["a message", () => mock.last().emit({ scope: "agent-runs" })],
  ])("%s keeps the stream alive", (_name, traffic) => {
    const view = mount();
    act(() => mock.last().emitOpen());
    advance(50_000);
    act(() => traffic());
    advance(50_000);
    expect(mock.instances()).toHaveLength(1);
    expect(view.getByTestId("probe")).toHaveTextContent("up");
  });

  it("goes down when the stream never opens", () => {
    const view = mount();
    advance(EVENTS_STALE_MS);
    expect(view.getByTestId("probe")).toHaveTextContent("down");
    expect(mock.instances()).toHaveLength(2);
  });

  it("a reopen after a stale close refetches the event-driven state", () => {
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    mount();
    act(() => mock.last().emitOpen());
    advance(EVENTS_STALE_MS);
    expect(invalidate).not.toHaveBeenCalled();
    act(() => mock.last().emitOpen());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: taskRunsRootKey });
  });

  it("closes the current stream and its timer on unmount", () => {
    const view = mount();
    view.unmount();
    advance(2 * EVENTS_STALE_MS);
    expect(mock.instances()).toHaveLength(1);
    expect(mock.last().closed).toBe(true);
  });
});
