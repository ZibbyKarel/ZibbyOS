import type { Approval, RunKind, TaskOutput, TaskRun, TaskRunStatus } from "@zibby/contracts";
import type { DotTone, IconName, LegacyStateTone, TagTone } from "@zibby/design-system";
import { VAULT_SOURCE_ID, brainNoteHref } from "../knowledge/brainModel";

/**
 * The Runs screen is a task feed: what the user asked for is the headline, the
 * agent/workflow/loop that processes it is metadata (`processor`). The merge that
 * used to live here (the per-kind run lists + still-waiting scheduled tasks, with a
 * loop's child runs folded out) now runs server-side — this file is types + the
 * pure presentation helpers the feed/detail render with.
 *
 * `RunView` is the web alias of the contract's {@link TaskRun}: a single import-swap
 * so every consumer that reads `run.kind`/`run.owner`/`run.status`/… keeps working,
 * and the "X is processing it" label reads `run.processor`.
 */
export type RunView = TaskRun;

/** Re-exported from the contract so existing `from "../run"` imports keep resolving. */
export type { RunKind };

/** Feed status: the shared run states plus the not-yet-fired `scheduled`, the
 * retries-parked `parked` (approval-parked workflows keep reading as
 * `awaiting-approval` — that mapping is load-bearing for the approvals gate), and
 * Phase 8's pre-dispatch budget holds `held` (over a cap, behind an approval) and
 * `queued` (waiting for a concurrency slot). Aliased to the contract's `TaskRunStatus`. */
export type FeedStatus = TaskRunStatus;

/**
 * The feed row a selection (`?run=<id>`) points at, falling back to the first row of
 * the (already filtered) list. Matches `runId` OR `taskId` so a selection survives the
 * feed identity shift when a `pending` task (keyed by its task id) flips to its
 * dispatched run (keyed by the run ref): the New Task dialog redirects with the task
 * id, and both the pending card (`runId === taskId`) and the later run (`taskId` set)
 * match it. Returns null when the list is empty.
 */
export function findSelectedRun(list: readonly RunView[], selId: string | null): RunView | null {
  return (
    list.find((r) => r.runId === selId || (selId != null && r.taskId === selId)) ?? list[0] ?? null
  );
}

/**
 * Kinds whose run owns a single live process the backend can actually kill (Phase
 * 43 — `stopTaskRun` generalized past agent-only). A `scheduled` row has no run
 * behind it yet — nothing to interrupt.
 */
const STOPPABLE_KINDS = new Set<RunKind>(["agent", "workflow", "loop"]);

/** Not yet started: the Bridge Runs widget lists these below the started runs in its Active group. */
export const WAITING_STATES = new Set(["scheduled", "queued", "held"]);

/**
 * todo-12: whether the dashboard Runs widget lists a run. Automation-fired runs belong to the
 * Automation runs widget — except one waiting on the operator (parked / awaiting approval),
 * whose actions only the Runs widget offers.
 */
export function showsInRunsWidget(run: Pick<RunView, "automationId" | "status">): boolean {
  return !run.automationId || run.status === "parked" || run.status === "awaiting-approval";
}

/** A still-waiting task (never dispatched) — "stop" cancels it out of the queue. */
export function isCancellableRun(run: Pick<RunView, "kind" | "status">): boolean {
  return run.kind === "scheduled" && WAITING_STATES.has(run.status);
}

/** Whether the Stop action applies to `run` at all — a stoppable kind with something to stop. */
export function isStoppableRun(run: Pick<RunView, "kind" | "status">): boolean {
  if (!STOPPABLE_KINDS.has(run.kind)) return false;
  switch (run.status) {
    case "running":
      return true;
    // Held on an approval: a workflow's stage child, or an agent's held intent (cancel denies it).
    case "awaiting-approval":
      return run.kind !== "loop";
    // A parked/paused workflow has no process — stop cancels it (→ interrupted).
    case "parked":
    case "paused":
      return run.kind === "workflow";
    // Waiting on the usage window — stop drops the auto-resume (loops have no such path yet).
    case "paused-limit":
      return run.kind !== "loop";
    default:
      return false;
  }
}

/** Live, or a task still waiting to dispatch — a handover would double the work. */
const LIVE_FOR_HANDOVER = new Set(["running", "pending", "queued", "scheduled"]);
/** States a run leaves on its own — the API stops it before the handover. */
const STOP_BEFORE_HANDOVER = new Set(["paused-limit", "awaiting-approval", "parked", "paused"]);

/** Whether "Hand over task" applies (mirrors `TaskRunsService.handover`'s refusals). */
export function isHandoverableRun(run: Pick<RunView, "kind" | "status">): boolean {
  if (LIVE_FOR_HANDOVER.has(run.status)) return false;
  return !STOP_BEFORE_HANDOVER.has(run.status) || isStoppableRun(run);
}

/** Whether Pause applies: only a workflow parks, at a stage boundary still ahead of it. */
export function isPausableRun(run: Pick<RunView, "kind" | "status" | "pauseRequested">): boolean {
  if (run.kind !== "workflow" || run.pauseRequested) return false;
  return run.status === "running" || run.status === "awaiting-approval";
}

/**
 * Whether the "Resume" (re-run) action applies: a run that ended in error or
 * interrupted. An AGENT run re-runs in place (Phase 49 — continuing its claude session
 * via `--resume` when one was captured, see {@link RunView.sessionId}); a workflow/loop
 * run continues from the phase/iteration it stopped on (the API falls back to a fresh
 * task re-run when nothing ran yet).
 */
export function isResumableRun(run: Pick<RunView, "kind" | "status" | "parked">): boolean {
  // A parked run with a `parked` surface resumes through its note panel; one without
  // (e.g. a legacy staffing park) has nothing else to offer, so it gets the plain re-run button.
  const parkedNoPanel = run.status === "parked" && !run.parked;
  if (run.status !== "error" && run.status !== "interrupted" && !parkedNoPanel) return false;
  return run.kind === "agent" || run.kind === "workflow" || run.kind === "loop";
}

/**
 * Task-first display name: the explicit task title, else (for runs born from a
 * task) the task's own name, else the run's prompt, else the routed target id.
 * A workflow run's `prompt` is the "fáze: X" progress string — a subtitle, never
 * a headline — so a workflow falls straight to its workflow id when it has no
 * task name, rather than showing the current phase where the task name belongs.
 */
export function runTitle(run: RunView): string {
  if (run.kind === "workflow") return run.title || run.taskTitle || run.owner;
  return run.title || run.taskTitle || run.prompt || run.owner;
}

/** Extensions that are clearly NOT markdown — everything else defaults to markdown
 * (a produced text artifact is normally a markdown doc; Phase 41). */
const NON_MARKDOWN_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "json",
  "yml",
  "yaml",
  "css",
  "html",
  "py",
  "sh",
  "go",
  "rs",
  "java",
  "rb",
  "php",
  "sql",
  "xml",
  "toml",
  "txt",
  "csv",
  "log",
]);

/**
 * Whether a produced file artifact should render as formatted markdown rather than a
 * plain code block — `.md`/`.markdown`, or a name with no recognized extension (the
 * common shape for a written artifact). A clearly non-markdown code/text file (`.ts`,
 * `.json`, `.txt`, …) keeps the existing `CodeBlock`.
 */
export function isMarkdownFilename(name: string | undefined): boolean {
  if (!name) return true;
  const dot = name.lastIndexOf(".");
  if (dot < 0) return true;
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext === "md" || ext === "markdown") return true;
  return !NON_MARKDOWN_EXTENSIONS.has(ext);
}

/** The full-page viewer for a run's produced output (`/activity/runs/[runId]/output`). */
export function runOutputViewerHref(runId: string): string {
  return `/activity/runs/${encodeURIComponent(runId)}/output`;
}

/**
 * Where a run's produced output opens in a new window: an opened PR on its git host
 * (GitHub/GitLab — whatever url was stored), a vault-note `file` output in the vault,
 * any other produced file/artifact in the {@link runOutputViewerHref} viewer. `null`
 * when the run surfaced nothing openable (in flight, `void`, no artifact).
 */
export function runOutputHref(
  run: Pick<
    RunView,
    | "runId"
    | "kind"
    | "status"
    | "prOutput"
    | "outputArtifactName"
    | "taskOutputKind"
    | "taskOutcomeSummary"
  >,
  taskOutput?: TaskOutput,
): string | null {
  if (run.prOutput) return run.prOutput.url;
  if (run.status !== "done") return null;
  if (run.kind === "workflow") {
    return run.outputArtifactName ? runOutputViewerHref(run.runId) : null;
  }
  const summary = run.taskOutcomeSummary;
  if (!summary) return null;
  // A legacy PR outcome (no structured `prOutput`) only carries the url in its summary.
  if (run.taskOutputKind === "pr") return summary.match(/https?:\/\/\S+/)?.[0] ?? null;
  if (run.taskOutputKind !== "file") return null;
  if (taskOutput?.type === "file" && taskOutput.dest === "vault") {
    return brainNoteHref(VAULT_SOURCE_ID, taskOutput.to);
  }
  return runOutputViewerHref(run.runId);
}

/**
 * The pending approval that belongs to a run waiting on the gate. Agent runs
 * match exactly; a workflow run's approval is keyed by the STAGE run id
 * (`${workflowRunId}.${phaseId}_…`), so workflow rows match on the prefix.
 * A Phase-8 budget-`held` task names its spend-past-cap override approval directly
 * (`approvalId`), so the held task's detail can surface — and decide — the same
 * override that lives in the approvals queue, rather than the operator hunting for it.
 * Generic so the enriched `DashboardApproval` view flows through unchanged.
 */
export function approvalForRun<A extends Pick<Approval, "id" | "runId">>(
  queue: readonly A[],
  run: Pick<RunView, "runId" | "kind" | "status" | "approvalId" | "taskId">,
): A | undefined {
  // A held dispatch points at its override approval by id (it is not "awaiting-approval"
  // — it hasn't run yet — but the gate decision is the same one queued elsewhere).
  if (run.status === "held") {
    return run.approvalId ? queue.find((a) => a.id === run.approvalId) : undefined;
  }
  if (run.status !== "awaiting-approval") return undefined;
  return matchRunApproval(queue, run);
}

function matchRunApproval<A extends Pick<Approval, "id" | "runId">>(
  queue: readonly A[],
  run: Pick<RunView, "runId" | "kind" | "approvalId" | "taskId">,
): A | undefined {
  return queue.find(
    (a) =>
      // A parent parked on a sub-run points at the sub-run's gate by id.
      a.id === run.approvalId ||
      a.runId === run.runId ||
      // A PR-inbox gate raised after the run finished is keyed by the owning task.
      (run.taskId !== undefined && a.runId === run.taskId) ||
      (run.kind === "workflow" && a.runId.startsWith(`${run.runId}.`)),
  );
}

/**
 * The pending approval of a retries-`parked` run, if any. Parking after exhausted retries
 * creates no approval, so this is usually undefined — but when one exists the run is already
 * counted through the approvals queue and must not be counted again.
 */
export function approvalForParkedRun<A extends Pick<Approval, "id" | "runId">>(
  queue: readonly A[],
  run: Pick<RunView, "runId" | "kind" | "status" | "approvalId" | "taskId">,
): A | undefined {
  return run.status === "parked" ? matchRunApproval(queue, run) : undefined;
}

/**
 * `parked` runs (retries / limit park) with no pending approval. The "needs you" counter is
 * the approvals plus these — a parked run that has an approval is already one of the approvals.
 */
export function parkedRunsWithoutApproval<A extends Pick<Approval, "id" | "runId">>(
  runs: readonly RunView[],
  queue: readonly A[],
): RunView[] {
  return runs.filter((r) => r.status === "parked" && !approvalForParkedRun(queue, r));
}

export interface RunStateMeta {
  /** i18n key suffix under `runs.state.*`. */
  key: FeedStatus;
  badge: TagTone;
  dot: DotTone;
  glyph: IconName;
  pulse: boolean;
}

export const RUN_STATE: Record<FeedStatus, RunStateMeta> = {
  scheduled: {
    key: "scheduled",
    badge: "neutral",
    dot: "idle",
    glyph: "clock",
    pulse: false,
  },
  // Accepted; its run is spawning in the background. Reads as live (pulses) — it
  // flips to `running` in place the moment the run starts.
  pending: {
    key: "pending",
    badge: "neutral",
    dot: "run",
    glyph: "pulse",
    pulse: true,
  },
  running: {
    key: "running",
    badge: "run",
    dot: "run",
    glyph: "run",
    pulse: true,
  },
  "awaiting-approval": {
    key: "awaiting-approval",
    badge: "warn",
    dot: "wait",
    glyph: "wait",
    pulse: true,
  },
  done: { key: "done", badge: "ok", dot: "ok", glyph: "ok", pulse: false },
  error: {
    key: "error",
    badge: "bad",
    dot: "bad",
    glyph: "warn",
    pulse: false,
  },
  interrupted: {
    key: "interrupted",
    badge: "neutral",
    dot: "idle",
    glyph: "stop",
    pulse: false,
  },
  parked: {
    key: "parked",
    badge: "warn",
    dot: "wait",
    glyph: "wait",
    pulse: false,
  },
  paused: {
    key: "paused",
    badge: "neutral",
    dot: "idle",
    glyph: "pause",
    pulse: false,
  },
  "paused-limit": {
    key: "paused-limit",
    badge: "neutral",
    dot: "wait",
    glyph: "pause",
    pulse: false,
  },
  held: {
    key: "held",
    badge: "warn",
    dot: "wait",
    glyph: "pause",
    pulse: false,
  },
  queued: {
    key: "queued",
    badge: "neutral",
    dot: "idle",
    glyph: "clock",
    pulse: false,
  },
};

/**
 * `RUN_STATE.badge`'s `TagTone` narrowed to the pre-ZibbyOS {@link LegacyStateTone}
 * vocabulary (the DS component props this feeds — `Typography`'s `TypographyTone`,
 * `Progress`'s `ProgressTone`, `Icon`'s `IconTone` — stay on that vocabulary until
 * ZA-02 restyles them) — `undefined` for `neutral` (and the risk-kind tones,
 * unreachable here). One source, two readers: the state chip's `Tag` tone stays a
 * `TagTone` (it also needs `neutral` and accepts the canonical vocabulary too via
 * `AnyStateTone`), while a card's left `edge` bar / progress fill / header glow all
 * read this narrower tone so "what color is this state" is decided exactly once.
 */
const BADGE_TO_STATE_TONE: Partial<Record<TagTone, LegacyStateTone>> = {
  ok: "ok",
  warn: "warn",
  bad: "bad",
  run: "run",
};

/**
 * A run status's state-tone, or `undefined` for a neutral (non-live,
 * non-terminal-outcome) status like `scheduled`/`queued`/`interrupted` — those
 * read as matte with no accent color, per "color = state" (a status with no
 * strong state doesn't borrow one).
 */
export function runStateTone(status: FeedStatus): LegacyStateTone | undefined {
  return BADGE_TO_STATE_TONE[RUN_STATE[status].badge];
}

const KIND_GLYPH: Record<RunKind, IconName> = {
  agent: "bot",
  workflow: "flow",
  loop: "retry",
  scheduled: "clock",
};

/** Resolve a run's display glyph from the catalog (agent), else by kind. */
export function runGlyph(run: RunView, glyphById: Map<string, IconName>): IconName {
  return glyphById.get(run.owner) ?? KIND_GLYPH[run.kind];
}
