"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, createContext, useContext, useEffect, useState } from "react";
import { getRunningAgentsQueryKey } from "../agents/queries/keys";
import { type ActivityEntry, INBOX_REFRESH_ACTIVITY_KINDS } from "@zibby/contracts";
import { getProposalsQueryKey } from "../proposals/queries/useProposalsQuery";
import { getApprovalsQueryKey } from "../approvals/queries/keys";
import { getAutomationsQueryKey } from "../automations/queries";
import { getGoalsQueryKey } from "../goals/queries";
import { getBudgetQueryKey, getCiStatusQueryKey } from "../projects/queries/keys";
import { getProjectHealthQueryKey } from "../project-health/queries/useProjectHealthQuery";
import { getActivityQueryKey } from "../activity/queries/useActivityQuery";
import { prependActivityEntry } from "../activity/queries/useActivityFeedInfiniteQuery";
import { getDayOverviewQueryKey } from "../briefing/queries/useDayOverviewQuery";
import { getBriefingQueryKey } from "../briefing/queries/useBriefingQuery";
import { invalidateRoadmapViews } from "../roadmap/queries/invalidateRoadmapViews";
import { getInboxPrsQueryKey, getInboxRootKey } from "../inbox/queries/useInboxPrsQuery";
import { getChannelItemsQueryKey } from "../integrations/queries/useChannelItemsQuery";
import { getWorkflowRunQueryKey } from "../workflows/queries/keys";
import { getScheduledTasksQueryKey } from "../tasks/queries/useScheduledTasksQuery";
import { getTaskDetailRootKey } from "../tasks/queries/useTaskQuery";
import { getDownloadCollectorQueryKey, getDownloadsRootKey } from "../downloads/queries/keys";
import { refreshDownloadBatch } from "../downloads/queries/refreshDownloadBatch";
import { API_URL } from "../../state/api";
import { blackboardRootKey } from "../blackboard/queries/keys";
import { taskRunsRootKey } from "./queries/keys";

/**
 * Payload mirror of the API's events (see apps/api/src/shared/sse/sse.ts and the
 * channels SSE merge). Run events carry `{ scope, runId, status }`; channel-item
 * events carry `{ scope: "channel-items", itemId, state }`. Unknown scopes are
 * ignored, so the channel scope was safe to add to the server merge. Exported (Phase
 * 89) so the department web's particle mapping can type the events it reads off
 * {@link onRunEvent} without re-declaring the shape.
 */
export interface RunStatusEvent {
  scope:
    | "agent-runs"
    | "workflow-runs"
    | "loop-runs"
    | "channel-items"
    | "activity"
    | "approvals"
    | "automation-fires"
    | "goals"
    | "ai-engine-switch"
    | "downloads"
    | "blackboard";
  runId?: string;
  /** Downloads scope only: the batch whose items changed. */
  batchId?: string;
  /** Downloads scope only: the link collector changed (a signal without content). */
  collector?: boolean;
  /** Automation-fires scope only (todo-4): the fired automation and the fire record. */
  automationId?: string;
  fireId?: string;
  /** Goals scope only: the goal whose state or timeline changed. */
  goalId?: string;
  status?: string;
  /** Activity-scope only: the recorded kind (drives the briefing refetch). */
  kind?: string;
  /** Activity-scope only: the full entry, prepended onto the live-log feed. */
  entry?: ActivityEntry;
}

type RunEventListener = (event: RunStatusEvent) => void;

/**
 * Phase 89: every parsed event the provider's ONE `EventSource` receives, fanned out
 * to plain listeners — no second connection, no state library, no re-shaping. A
 * module-level set rather than context state because the provider is mounted once,
 * high in the tree ("Mounted once, high in the tree" — see the provider's own doc
 * comment below); a listener added before the provider itself mounts (or surviving
 * across a remount in tests) still works, since it's independent of any component
 * instance. The department web's particle layer (`DepartmentWeb`) is the first
 * consumer: it turns a real dispatch/report transition into a center↔node flight,
 * never a timer.
 */
const listeners = new Set<RunEventListener>();

/** Subscribe to every `RunStatusEvent` the provider parses. Returns an unsubscribe. */
export function onRunEvent(listener: RunEventListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Whether the unified `/api/events` SSE channel is currently connected. The run
 * queries read this: while it's `true` they drop their polling intervals and rely
 * on stream-driven invalidation; when it's `false` (no provider, SSE blocked by a
 * proxy, or mid-reconnect) they fall back to their original self-gating polls, so
 * the dashboard degrades gracefully instead of going stale.
 */
type RunEventsStatus = "connecting" | "open" | "down";

const RunEventsContext = createContext<RunEventsStatus>("connecting");

export function useRunEventsConnected(): boolean {
  return useContext(RunEventsContext) === "open";
}

/** Silence on `/api/events` for this long counts as an unreachable API. */
export const EVENTS_STALE_MS = 60_000;

/**
 * Whether the API is unreachable — the `/api/events` stream errored and hasn't
 * reopened since. Unlike {@link useRunEventsConnected} the initial handshake does
 * NOT count as down, so a page load doesn't flash an error. EventSource keeps
 * retrying on its own; the first successful reopen clears it.
 */
export function useApiUnreachable(): boolean {
  return useContext(RunEventsContext) === "down";
}

/**
 * Opens one `EventSource` to the API's multiplexed status channel and turns each
 * run transition into a targeted query invalidation — replacing the per-view
 * polling of the running list, the all-runs history (both 2s) and the workflow
 * aggregate (1s). The channel is just a signal ("this family changed, refetch"),
 * keeping the list endpoints the single source of truth. EventSource reconnects on
 * its own (nothing is replayed); we track connectivity so the queries know whether
 * to self-poll as a fallback. Mounted once, high in the tree.
 */
export function RunEventsProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<RunEventsStatus>("connecting");

  useEffect(() => {
    if (!API_URL || typeof EventSource === "undefined") return;
    // todo-17: events emitted while the stream was down are lost (no replay), and polling
    // stops again the moment it reopens — so a reopen refetches the event-driven state. Not
    // the PR inbox: it hits GitHub and keeps its own 15-min poll.
    let dropped = false;
    // A hung API keeps the stream open and silent. The server sends `event: ping` every 25 s
    // (`HEARTBEAT_MS` in apps/api/src/shared/sse/sse.ts), so this is two missed pings plus slack.
    let source: EventSource;
    let stale: ReturnType<typeof setTimeout>;
    const alive = () => {
      clearTimeout(stale);
      stale = setTimeout(() => {
        source.close();
        dropped = true;
        setStatus("down");
        open();
      }, EVENTS_STALE_MS);
    };
    const onopen = () => {
      alive();
      if (dropped)
        for (const queryKey of [
          taskRunsRootKey,
          getApprovalsQueryKey(),
          getScheduledTasksQueryKey(),
          getTaskDetailRootKey(),
          getActivityQueryKey(),
          getBriefingQueryKey(),
          getGoalsQueryKey(),
          getDownloadsRootKey(),
          blackboardRootKey,
        ])
          void qc.invalidateQueries({ queryKey });
      dropped = false;
      setStatus("open");
    };
    const onerror = () => {
      dropped = true;
      setStatus("down");
    };
    const onmessage = (event: MessageEvent<string>) => {
      alive();
      let parsed: RunStatusEvent;
      try {
        parsed = JSON.parse(event.data) as RunStatusEvent;
      } catch {
        return;
      }
      // Fan out to plain subscribers first (Phase 89) — every scope, unfiltered;
      // consumers decide what's actionable, the same posture the invalidation
      // branches below already take toward unknown scopes. Isolated per-listener:
      // a subscriber's bug must never break the invalidation this provider exists
      // for, so one throwing listener is swallowed (loudly, via console.error) and
      // the rest still run.
      listeners.forEach((listener) => {
        try {
          listener(parsed);
        } catch (error) {
          console.error("RunEventsProvider: onRunEvent listener threw", error);
        }
      });
      if (parsed.scope === "agent-runs") {
        void qc.invalidateQueries({ queryKey: getRunningAgentsQueryKey() });
        void qc.invalidateQueries({ queryKey: taskRunsRootKey });
        // A run starting/ending changes a project's running count + may drain the
        // queue (held → dispatched), so the budget readout must refresh too.
        void qc.invalidateQueries({ queryKey: getBudgetQueryKey() });
        if (parsed.status === "awaiting-approval") {
          void qc.invalidateQueries({ queryKey: getApprovalsQueryKey() });
        }
        // Fáze 14.4: the chat's inline run card (Fáze 14.3) reads the single-run
        // aggregate (`useWorkflowRunQuery`) for agent runs too, not only workflow/
        // chain runs — without invalidating it here the card would only ever
        // update off that query's 1s fallback poll instead of this push.
        if (parsed.runId) {
          void qc.invalidateQueries({ queryKey: getWorkflowRunQueryKey(parsed.runId) });
        }
      } else if (parsed.scope === "workflow-runs" && parsed.runId) {
        void qc.invalidateQueries({ queryKey: taskRunsRootKey });
        // The single-run aggregate (a loop's workflow maker timeline) is keyed by id.
        void qc.invalidateQueries({ queryKey: getWorkflowRunQueryKey(parsed.runId) });
        void qc.invalidateQueries({ queryKey: getBudgetQueryKey() });
        if (parsed.status === "parked") {
          void qc.invalidateQueries({ queryKey: getApprovalsQueryKey() });
        }
      } else if (parsed.scope === "loop-runs") {
        // Phase 10: a loop transition refreshes the feed; a parked loop is a Tier-3
        // decision, so refresh the approvals/briefing surfaces it rides too.
        void qc.invalidateQueries({ queryKey: taskRunsRootKey });
        void qc.invalidateQueries({ queryKey: getBudgetQueryKey() });
        if (parsed.status === "parked") {
          void qc.invalidateQueries({ queryKey: getBriefingQueryKey() });
        }
      } else if (parsed.scope === "approvals") {
        // todo-17: a decision whose runner effect has finished (gate stamp discarded, push
        // done). Its `approval-*` activity fired BEFORE the runner acted, so refetch now.
        void qc.invalidateQueries({ queryKey: getApprovalsQueryKey() });
        // Inline chat approval cards read one approval by id (detail family).
        void qc.invalidateQueries({ queryKey: ["approvals", "detail"] });
        void qc.invalidateQueries({ queryKey: taskRunsRootKey });
        void qc.invalidateQueries({ queryKey: getScheduledTasksQueryKey() });
        void qc.invalidateQueries({ queryKey: getTaskDetailRootKey() });
        // todo-2: a PR gate (review post, comment fixes + replies, rebase / CI push) changed the
        // PR — refetch the list and any open PR detail (threads, diff) now that it landed.
        if (parsed.kind?.startsWith("pr-")) {
          void qc.invalidateQueries({ queryKey: getInboxRootKey() });
        }
      } else if (parsed.scope === "automation-fires" && parsed.automationId) {
        // todo-4/5: a fire started or finished — the `["automations"]` prefix refetches the
        // list's `lastFire` (widget, sheet) and every automation's fire history (detail page).
        void qc.invalidateQueries({ queryKey: getAutomationsQueryKey() });
      } else if (parsed.scope === "goals") {
        // goals-mandates: the `["goals"]` prefix covers the list, the detail, state and timeline.
        void qc.invalidateQueries({ queryKey: getGoalsQueryKey() });
        // Today's text summarizes the goals; the server rewrites it only on a real state change.
        void qc.invalidateQueries({ queryKey: getDayOverviewQueryKey() });
      } else if (parsed.scope === "ai-engine-switch") {
        // The applied engine, a queued switch and the active count all live under `["system"]`.
        void qc.invalidateQueries({ queryKey: ["system"] });
      } else if (parsed.scope === "downloads" && parsed.collector) {
        void qc.invalidateQueries({ queryKey: getDownloadCollectorQueryKey() });
      } else if (parsed.scope === "downloads" && parsed.batchId) {
        // Every state change, and at most once a second while bytes arrive: write that one batch
        // into the caches rather than refetching the list of all of them.
        void refreshDownloadBatch(qc, parsed.batchId);
      } else if (parsed.scope === "blackboard") {
        // A signal without content, at most once a second: refetch the board and open thread.
        void qc.invalidateQueries({ queryKey: blackboardRootKey });
      } else if (parsed.scope === "channel-items") {
        // Triage filed/transitioned an inbound item — refresh the inbox and the
        // approvals queue (a Tier-3 reply lands as a pending channel approval).
        void qc.invalidateQueries({ queryKey: getChannelItemsQueryKey() });
        void qc.invalidateQueries({ queryKey: getApprovalsQueryKey() });
      } else if (parsed.scope === "activity") {
        // A new activity entry was recorded. The rail's live-log feed gets the full
        // entry prepended (no refetch); the small overview feed AND the briefing
        // card invalidate — the GET briefing is a live assembly of pending approvals,
        // parked runs and channel items, all of which emit activity entries, so any
        // recorded action can change what the card should show.
        if (parsed.entry) prependActivityEntry(qc, parsed.entry);
        void qc.invalidateQueries({ queryKey: getActivityQueryKey() });
        void qc.invalidateQueries({ queryKey: getBriefingQueryKey() });
        // An approval born outside a run transition (e.g. a task held on budget)
        // announces itself only as `approval-requested` activity — refresh the
        // pending queue off it so the gate surfaces without waiting for a poll.
        if (parsed.kind?.startsWith("approval-")) {
          void qc.invalidateQueries({ queryKey: getApprovalsQueryKey() });
        }
        // A finished run reads awaiting-approval only once its task's approval exists,
        // which is after the run's own `done` event — refetch the run feed + tasks now.
        // todo-16: any task transition too (outcome, dispatch, hold…) — a run's view status is
        // derived from its task, and the final `task-outcome` of a gated rebase is the event
        // that turns it from "waiting for you" into done in BOTH feeds (live + archive).
        if (parsed.kind?.startsWith("approval-") || parsed.kind?.startsWith("task-")) {
          void qc.invalidateQueries({ queryKey: taskRunsRootKey });
          void qc.invalidateQueries({ queryKey: getScheduledTasksQueryKey() });
          void qc.invalidateQueries({ queryKey: getTaskDetailRootKey() });
        }
        // Bridge "Návrhy": a decided proposal, or an agent-factory candidate's approval
        // being requested / decided, changes the open-proposals list.
        if (parsed.kind === "proposal-decided" || parsed.kind?.startsWith("approval-")) {
          void qc.invalidateQueries({ queryKey: getProposalsQueryKey() });
        }
        // N4b: a monitor alert means the watcher just refreshed the CI status
        // sidecar too — refresh the project-detail chip without waiting for its
        // slow interval (which exists for the silent green recovery).
        if (parsed.kind === "monitor-alert") {
          void qc.invalidateQueries({ queryKey: getCiStatusQueryKey() });
        }
        // A project's health check flipped (down / recovered) — state, so refresh the
        // status now instead of waiting for its 60 s poll.
        if (parsed.kind === "project-health-down" || parsed.kind === "project-health-recovered") {
          void qc.invalidateQueries({ queryKey: getProjectHealthQueryKey() });
        }
        // A ZIBBY action changed PRs/issues (task opened a PR, merge, roadmap dispatch) —
        // refresh the inbox now; otherwise it waits for its 15-min poll. The TODO list
        // (open manual roadmap tasks) rides the same kinds: the gate's
        // `roadmap-item-dispatched` / `roadmap-item-outcome` are its lifecycle changes.
        if (
          parsed.kind &&
          (INBOX_REFRESH_ACTIVITY_KINDS as readonly string[]).includes(parsed.kind)
        ) {
          void qc.invalidateQueries({ queryKey: getInboxPrsQueryKey() });
          // Board, ticket page and Inbox list.
          invalidateRoadmapViews(qc);
        }
      }
      // A new run may be a scheduled task firing (scheduled → dispatched); refresh
      // the deferred queue so the waiting card swaps for its run instead of doubling.
      if (parsed.status === "running") {
        void qc.invalidateQueries({ queryKey: getScheduledTasksQueryKey() });
      }
    };

    const open = () => {
      source = new EventSource(`${API_URL}/api/events`, { withCredentials: true });
      source.onopen = onopen;
      source.onerror = onerror;
      source.onmessage = onmessage;
      source.addEventListener("ping", alive);
      alive();
    };
    open();
    return () => {
      clearTimeout(stale);
      source.close();
      setStatus("connecting");
    };
  }, [qc]);

  return <RunEventsContext.Provider value={status}>{children}</RunEventsContext.Provider>;
}
