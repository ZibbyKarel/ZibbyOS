import type {
  ActivityEntry,
  Approval,
  OperatorEventKind,
  ScheduledTask,
  WorkflowRun,
} from "@zibby/contracts";
import { parsePrUrl } from "../git-host/git-host-url";

/** The approval action a budget-held task's approval carries (task-scheduler's `SPEND_PAST_CAP`). */
const SPEND_PAST_CAP = "spend-past-cap";

/** Park reasons with no approval behind them — the run waits on a human review, not a decision. */
const NOTIFY_PARK_REASONS = new Set(["retries", "limit"]);

/** The Tier-3 kinds (surface and wait); every other kind is Tier-2 (act, then report). */
const TIER_3 = new Set<OperatorEventKind>([
  "review-finished",
  "approval-waiting",
  "run-parked",
  "budget-cap",
  "goal-parked",
]);

/** An activity entry mapped to something worth telling the operator. */
export interface OperatorEvent {
  kind: OperatorEventKind;
  tier: 2 | 3;
  /** What it is about — the dedupe target (PR url, task/run/approval id). */
  target: string;
  /** The state part of the dedupe key (`kind + target + state`). */
  state: string;
  /** The one-line subject (task title, activity summary). */
  title: string;
  /** Optional short context (the run's outcome summary — never a model call). */
  detail?: string;
  prUrl?: string;
  /** Phase 3 — the task/run (and run branch, when still known) the notification's thread binds to. */
  taskId?: string;
  runId?: string;
  branch?: string;
  /** ZIBBY web path for "Open in ZIBBY" (joined to `publicBaseUrl`). */
  path?: string;
}

/** Read-only lookups the mapping needs to enrich an entry (PR url, park reason). */
export interface OperatorEventLookups {
  task(id: string): Promise<ScheduledTask | null>;
  approval(id: string): Promise<Approval | null>;
  workflowRun(id: string): WorkflowRun | null;
}

const event = (e: Omit<OperatorEvent, "tier">): OperatorEvent => ({
  ...e,
  tier: TIER_3.has(e.kind) ? 3 : 2,
});

const isPrUrl = (url: string | undefined): url is string => {
  if (!url?.startsWith("https://")) return false;
  const pr = parsePrUrl(url);
  return pr !== null && (pr.kind === "gitlab" || pr.host === "github.com");
};

/** PR-inbox tasks report through their own approvals, not a "run completed" line. */
const isPrInboxTask = (t: ScheduledTask): boolean =>
  !!(t.prReview || t.prRebase || t.prAddressComments || t.prFixCi || t.prCiTriage);

/**
 * Map one EXISTING activity entry to an operator event, or `null` — the default for
 * every kind not listed here, which is how Tier-1 (silent) work is never sent. No
 * new emit points: everything rides the activity stream the feed already uses.
 *
 * - `task-outcome` done → `pr-opened` (the task's `pr` output) or `run-completed`
 * - `approval-requested` → `review-finished` (a `pr-review` approval), `budget-cap`
 *   (`spend-past-cap`) or `approval-waiting`
 * - `workflow-parked` (retries/limit only) / `loop-parked` → `run-parked`
 * - `monitor-alert` → `ci-red` (being fixed)
 * - `briefing-generated` → `briefing`
 * - `autopilot-action` → `autopilot-action` (Phase 4); `autopilot-changed` (on/off) is not pushed
 * - `goal-parked` → `goal-parked`; `goal-done`, `goal-merged` and `goal-acted` with `action: report` →
 *   `goal-update` (links to `/work/goals/<id>`; `state` = the entry id, so each one is sent)
 */
export async function toOperatorEvent(
  entry: ActivityEntry,
  lookups: OperatorEventLookups,
): Promise<OperatorEvent | null> {
  const { refs } = entry;
  switch (entry.kind) {
    case "task-outcome": {
      if (refs.status !== "done" || !refs.taskId) return null;
      const task = await lookups.task(refs.taskId);
      if (!task || isPrInboxTask(task)) return null;
      const title = task.title || task.text.slice(0, 120);
      const detail = task.outcome?.summary;
      const pr = task.outcome?.pr?.url;
      const path = `/work/tasks/${task.id}`;
      const bind = {
        taskId: task.id,
        ...(task.runRef ? { runId: task.runRef } : {}),
        ...(task.pendingOutput?.branch ? { branch: task.pendingOutput.branch } : {}),
      };
      return pr
        ? event({
            kind: "pr-opened",
            target: pr,
            state: "open",
            title,
            detail,
            prUrl: pr,
            path,
            ...bind,
          })
        : event({
            kind: "run-completed",
            target: task.id,
            state: "done",
            title,
            detail,
            path,
            ...bind,
          });
    }
    case "approval-requested": {
      const path = "/activity/approvals";
      if (!refs.approvalId) {
        // The roadmap gate's routing question rides the kind without an approval record.
        const target = refs.itemId ?? entry.id;
        return event({
          kind: "approval-waiting",
          target,
          state: "pending",
          title: entry.summary,
          path,
        });
      }
      const approval = await lookups.approval(refs.approvalId);
      // Phase 4 — autonomy already decided it; its own `autopilot-action` reports it.
      if (approval?.decidedBy === "autopilot") return null;
      const target = refs.approvalId;
      if (refs.status === "pr-review") {
        const task = approval ? await lookups.task(approval.runId) : null;
        const prUrl = task?.prReview?.url;
        const title = task?.prReview
          ? `${task.prReview.repo}#${task.prReview.number}`
          : entry.summary;
        return event({
          kind: "review-finished",
          target,
          state: "pending",
          title,
          path,
          ...(isPrUrl(prUrl) ? { prUrl } : {}),
        });
      }
      const kind = refs.action === SPEND_PAST_CAP ? "budget-cap" : "approval-waiting";
      const sourceUrl = approval?.sourceUrl;
      return event({
        kind,
        target,
        state: "pending",
        title: approval?.action ? `${approval.skill}: ${approval.action}` : entry.summary,
        detail: approval?.detail.split("\n")[0],
        path,
        ...(isPrUrl(sourceUrl) ? { prUrl: sourceUrl } : {}),
      });
    }
    case "workflow-parked": {
      if (!refs.runRef) return null;
      const reason = lookups.workflowRun(refs.runRef)?.parkedReason;
      if (!reason || !NOTIFY_PARK_REASONS.has(reason)) return null;
      return event({
        kind: "run-parked",
        target: refs.runRef,
        state: `parked:${reason}`,
        title: entry.summary,
        runId: refs.runRef,
        path: `/activity/runs/${refs.runRef}`,
      });
    }
    case "loop-parked": {
      if (!refs.loopRunId) return null;
      return event({
        kind: "run-parked",
        target: refs.loopRunId,
        state: "parked",
        title: entry.summary,
        runId: refs.loopRunId,
        path: `/activity/runs/${refs.loopRunId}`,
      });
    }
    case "run-stuck": {
      if (!refs.runRef) return null;
      return event({
        kind: "run-parked",
        target: refs.runRef,
        state: "stuck",
        title: entry.summary,
        runId: refs.runRef,
        path: `/activity/runs/${refs.runRef}`,
      });
    }
    case "monitor-alert":
      return event({
        kind: "ci-red",
        target: refs.itemId ?? entry.id,
        state: "fixing",
        title: entry.summary,
        path: "/activity/runs",
      });
    case "pr-ci-autofix-parked": {
      // CI auto-fix gave up on a PR: a human has to look (no approval behind it).
      const m = /^(.+)#(\d+)$/.exec(refs.itemId ?? "");
      // `repo#n` carries no host, so the task's recorded triage URL (GitHub or GitLab) wins. Every
      // entry the triage service writes names its task; when that task cannot be read the host is
      // unknown, so no github.com URL is guessed. Only a task-less (pre-GitLab) entry is rebuilt.
      const task = refs.taskId ? await lookups.task(refs.taskId).catch(() => null) : null;
      const triageUrl = task?.prCiTriage?.url;
      const prUrl = isPrUrl(triageUrl)
        ? triageUrl
        : m && !refs.taskId
          ? `https://github.com/${m[1]}/pull/${m[2]}`
          : undefined;
      return event({
        kind: "run-parked",
        target: refs.itemId ?? entry.id,
        state: "ci-autofix-parked",
        title: entry.summary,
        ...(refs.taskId ? { taskId: refs.taskId, path: `/work/tasks/${refs.taskId}` } : {}),
        ...(prUrl && isPrUrl(prUrl) ? { prUrl } : {}),
      });
    }
    case "briefing-generated":
      return event({
        kind: "briefing",
        target: refs.noteId ?? entry.at.slice(0, 10),
        state: "generated",
        title: entry.summary,
        path: "/dashboard/briefings",
      });
    case "autopilot-action":
      return event({
        kind: "autopilot-action",
        target: refs.approvalId ?? entry.id,
        state: "done",
        title: entry.summary,
        path: refs.approvalId ? "/activity/approvals" : "/activity",
      });
    case "goal-parked":
    case "goal-done":
    case "goal-merged":
    case "goal-acted": {
      if (!refs.goalId) return null;
      if (entry.kind === "goal-acted" && refs.action !== "report") return null;
      return event({
        kind: entry.kind === "goal-parked" ? "goal-parked" : "goal-update",
        target: `${refs.goalId}:${refs.itemId ?? "_"}`,
        state: entry.id,
        title: entry.summary,
        path: `/work/goals/${refs.goalId}`,
      });
    }
    default:
      return null;
  }
}
