import {
  BRIEFING_ALERTS_MAX,
  INITIATIVE_SEVERITY_RANK,
  InitiativeSeveritySchema,
  OPERATOR_QUESTION_ACTION,
} from "@zibby/contracts";
import type {
  ActivityEntry,
  Approval,
  Briefing,
  BriefingAlert,
  BriefingDepartmentLine,
  BriefingDidItem,
  BriefingEngagement,
  BriefingNeedsYouItem,
  BriefingWatchItem,
  ChannelItem,
  CiStatus,
  Goal,
  GoalState,
  LoopRun,
  Proposal,
  RoadmapItem,
  ScheduledTask,
  WorkflowRun,
} from "@zibby/contracts";

/** An enabled goal with its state (goals-mandates). */
export interface GoalWithState {
  goal: Goal;
  state: GoalState;
}

/** The raw inputs the briefing is assembled from — all gathered before this runs. */
export interface BriefingInput {
  now: Date;
  since: string;
  /** Pending approvals (Tier-3 decisions waiting). */
  approvals: Approval[];
  /** Parked workflow runs (status === "parked"). */
  parkedRuns: WorkflowRun[];
  /** Workflow runs finished since the cursor that left manual items (`operatorTodos`). */
  todoRuns?: WorkflowRun[];
  /** Phase 9: workflow runs currently paused on the usage limit (status "paused-limit"). */
  pausedLimitRuns?: WorkflowRun[];
  /** Phase 10: loop runs in flight (running / paused-limit) and parked (needs-you). */
  loopRuns?: LoopRun[];
  /** Channel items still in flight (state new or triaged). */
  channelItems: ChannelItem[];
  /** Activity entries recorded since the cursor (newest-first is fine; we sort). */
  activity: ActivityEntry[];
  /** Queued + held tasks (Phase 8.2) — the engagement rollup's waiting work. */
  tasks?: ScheduledTask[];
  /** M8: dead-lettered tasks (dispatch exhausted its retries) — each a needs-you. */
  deadLetteredTasks?: ScheduledTask[];
  /** N4b: last known CI statuses — a red one is a needs-you STATE line (no re-alerts). */
  ciStatuses?: CiStatus[];
  /** projectId → display name, so the rollup reads in the operator's terms. */
  projectNames?: Record<string, string>;
  /** One-line summaries from the past 7 daily vault notes (M3 7-day context). */
  trend7d?: string[];
  /** Proposed autonomous rules extracted from 30-day approval patterns (M4). */
  learnedPatterns?: string[];
  /** Recurring-manual-work "automate it?" suggestions (M5 GapDetector). */
  automationGaps?: string[];
  /** Weekly "3 app ideas" — interests × trends prototype pitches (M6). */
  appIdeas?: string[];
  /** NS2 F3b — per-department lines, gathered by the service (state + tier counts
   * from DepartmentsService, Ledger/Ops notes). Absent when the read failed. */
  departments?: BriefingDepartmentLine[];
  /** NS2 F4c — whether the self-knowledge vault note has drifted from a fresh
   * compose (gathered via `SelfKnowledgeService.check()`, fail-open to `false`). */
  selfKnowledgeDrift?: boolean;
  /** NS2 F5a — Security's open security findings (CVE/secret), read off its vault note. */
  securityFindings?: string[];
  /** NS2 F5b — Release's per-project merge-queue summary lines. */
  mergeQueue?: string[];
  /** NS2 F5c — Arch's new code-quality findings (god-nodes, cycles). */
  qualityFindings?: string[];
  /** NS2 F6c — heartbeat watchers currently probing stale (formatted lines,
   * gathered from the WatcherHealthRegistry, fail-open to `[]`). */
  staleWatchers?: string[];
  /** NS2 F8c — open personal reminders parsed from the `personal-reminders` vault
   * note (gathered by the service — `buildPersonalAgenda` derives the agenda
   * lines here from `channelItems`, so only reminders need to be gathered). */
  reminders?: string[];
  /** goals-mandates — enabled goals: parked instances are needs-you, active ones watched. */
  goals?: GoalWithState[];
  /** Open system proposals (`ProposalsService.list`) — each a needs-you decision. */
  proposals?: Proposal[];
  /** Roadmap items in `awaiting-merge` — PRs waiting for the operator's merge. */
  awaitingMerge?: RoadmapItem[];
}

/** Activity kinds that count as "ZIBBY did this for you". */
const DID_KINDS = new Set<ActivityEntry["kind"]>([
  "task-outcome",
  "channel-reply",
  "run-finished",
  "workflow-finished",
  "approval-approved",
  "self-api-write",
  "self-api-write-failed",
  "skill-updated",
  // Tier 2 (act, then report): what autonomy or an Automat action let through without a click.
  "autopilot-action",
]);

/** Max "did for you" lines surfaced (the rest are still in the activity feed). */
const DID_LIMIT = 10;

/**
 * NS2 F8c — today's personal calendar lines: calendar-kind channel items whose
 * event start (the `[<ISO>]` prefix the calendar adapter writes,
 * `calendar.adapter.ts:195`) falls on `now`'s date. Fail-open on parse: an
 * unparseable item is dropped, never throws. Deterministic (sorted by start) —
 * pure, exported for tests.
 */
export function buildPersonalAgenda(channelItems: ChannelItem[], now: Date): string[] {
  const today = now.toISOString().slice(0, 10);
  return channelItems
    .filter((i) => i.kind === "calendar")
    .map((i) => {
      const m = /^\[([^\]]+)\]\s*(.*)$/.exec(i.text);
      return m ? { start: m[1] ?? "", label: m[2] || i.text } : null;
    })
    .filter((e): e is { start: string; label: string } => e !== null && e.start.startsWith(today))
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((e) => `${e.start.slice(11, 16) || e.start} — ${e.label}`);
}

/**
 * Assemble a {@link Briefing} from gathered state — a PURE function (no Nest, no
 * I/O), so section selection, sorting, counts and the deterministic headline are
 * all snapshot-testable. "nothing needs you" (empty `needsYou`) is a valid,
 * first-class output.
 */
export function assembleBriefing(input: BriefingInput): Briefing {
  const loopRuns = input.loopRuns ?? [];
  const personalAgenda = buildPersonalAgenda(input.channelItems, input.now);
  const needsYou = buildNeedsYou(
    input.approvals,
    input.parkedRuns,
    loopRuns,
    input.deadLetteredTasks ?? [],
    input.ciStatuses ?? [],
    input.goals ?? [],
    input.todoRuns ?? [],
    input.proposals ?? [],
    input.awaitingMerge ?? [],
  );
  const { alerts, alertsMore } = buildAlerts(input.activity);
  const didForYou = buildDidForYou(input.activity);
  const watching = buildWatching(
    input.channelItems,
    input.pausedLimitRuns ?? [],
    loopRuns,
    input.goals ?? [],
  );
  const engagements = buildEngagements(
    input.tasks ?? [],
    didForYou,
    needsYou,
    input.projectNames ?? {},
  );
  const counts = {
    runsFinished: input.activity.filter((e) => isFinished(e) && !isFailed(e)).length,
    runsFailed: input.activity.filter(isFailed).length,
    parked: input.parkedRuns.length,
    approvalsPending: input.approvals.length,
    channelItemsNew: input.channelItems.filter((i) => i.state === "new").length,
  };
  const nothingNeedsYou = needsYou.length === 0;
  return {
    generatedAt: input.now.toISOString(),
    since: input.since,
    headline: deterministicHeadline(needsYou),
    nothingNeedsYou,
    needsYou,
    didForYou,
    watching,
    engagements,
    counts,
    ...(input.trend7d && input.trend7d.length > 0 ? { trend7d: input.trend7d } : {}),
    ...(input.learnedPatterns && input.learnedPatterns.length > 0
      ? { learnedPatterns: input.learnedPatterns }
      : {}),
    ...(input.automationGaps && input.automationGaps.length > 0
      ? { automationGaps: input.automationGaps }
      : {}),
    ...(input.appIdeas && input.appIdeas.length > 0 ? { appIdeas: input.appIdeas } : {}),
    ...(input.departments && input.departments.length > 0
      ? { departments: input.departments }
      : {}),
    ...(input.selfKnowledgeDrift ? { selfKnowledgeDrift: true } : {}),
    ...(input.securityFindings && input.securityFindings.length > 0
      ? { securityFindings: input.securityFindings }
      : {}),
    ...(input.mergeQueue && input.mergeQueue.length > 0 ? { mergeQueue: input.mergeQueue } : {}),
    ...(input.qualityFindings && input.qualityFindings.length > 0
      ? { qualityFindings: input.qualityFindings }
      : {}),
    ...(input.staleWatchers && input.staleWatchers.length > 0
      ? { staleWatchers: input.staleWatchers }
      : {}),
    ...(personalAgenda.length > 0 ? { personalAgenda } : {}),
    ...(input.reminders && input.reminders.length > 0 ? { reminders: input.reminders } : {}),
    ...(alerts.length > 0 ? { alerts } : {}),
    ...(alertsMore > 0 ? { alertsMore } : {}),
  };
}

/**
 * Initiative engine alerts (Tier 2: reported): the `initiative-finding` entries since the cursor
 * the engine marked `decision: "alert"` (at/above the item's minSeverity), most severe first, then
 * newest; capped at {@link BRIEFING_ALERTS_MAX} with the rest counted. The summary is the entry's,
 * which the engine composes from validated fields only. Pure.
 */
export function buildAlerts(activity: ActivityEntry[]): {
  alerts: BriefingAlert[];
  alertsMore: number;
} {
  const all: BriefingAlert[] = [];
  const at = new Map<BriefingAlert, string>();
  for (const e of activity) {
    if (e.kind !== "initiative-finding" || e.refs.decision !== "alert" || !e.refs.noteId) continue;
    const severity = InitiativeSeveritySchema.safeParse(e.refs.status);
    if (!severity.success) continue;
    const alert: BriefingAlert = {
      kind: "initiative-finding",
      severity: severity.data,
      summary: e.summary,
      noteId: e.refs.noteId,
      ...(e.refs.projectId ? { projectId: e.refs.projectId } : {}),
    };
    at.set(alert, e.at);
    all.push(alert);
  }
  all.sort(
    (a, b) =>
      INITIATIVE_SEVERITY_RANK[b.severity] - INITIATIVE_SEVERITY_RANK[a.severity] ||
      (at.get(b) ?? "").localeCompare(at.get(a) ?? ""),
  );
  return {
    alerts: all.slice(0, BRIEFING_ALERTS_MAX),
    alertsMore: Math.max(0, all.length - BRIEFING_ALERTS_MAX),
  };
}

/**
 * Roll the briefing up by engagement (Phase 8.2): one row per project that has
 * waiting tasks (queued/held) or attributable activity. `held` tasks count toward
 * `needsYou` (each is a Tier-3 budget decision); `didForYou` counts the attributable
 * activity lines. Pure — sorted needsYou desc, then name. Empty when nothing carries
 * a projectId, so a single-engagement operator sees no rollup noise.
 */
export function buildEngagements(
  tasks: ScheduledTask[],
  didForYou: BriefingDidItem[],
  needsYou: BriefingNeedsYouItem[],
  projectNames: Record<string, string>,
): BriefingEngagement[] {
  const rows = new Map<string, BriefingEngagement>();
  const row = (projectId: string): BriefingEngagement => {
    let r = rows.get(projectId);
    if (!r) {
      r = {
        projectId,
        name: projectNames[projectId] ?? projectId,
        needsYou: 0,
        didForYou: 0,
        queued: 0,
        held: 0,
      };
      rows.set(projectId, r);
    }
    return r;
  };
  for (const task of tasks) {
    if (!task.projectId) continue;
    if (task.status === "queued") row(task.projectId).queued += 1;
    else if (task.status === "held") {
      const r = row(task.projectId);
      r.held += 1;
      r.needsYou += 1;
    }
  }
  for (const item of didForYou) if (item.projectId) row(item.projectId).didForYou += 1;
  for (const item of needsYou) if (item.projectId) row(item.projectId).needsYou += 1;
  return [...rows.values()].sort((a, b) => b.needsYou - a.needsYou || a.name.localeCompare(b.name));
}

function buildNeedsYou(
  approvals: Approval[],
  parkedRuns: WorkflowRun[],
  loopRuns: LoopRun[],
  deadLetteredTasks: ScheduledTask[],
  ciStatuses: CiStatus[],
  goals: GoalWithState[],
  todoRuns: WorkflowRun[],
  proposals: Proposal[],
  awaitingMerge: RoadmapItem[],
): BriefingNeedsYouItem[] {
  const fromApprovals: BriefingNeedsYouItem[] = approvals.map((a) => {
    const question = a.action === OPERATOR_QUESTION_ACTION;
    return {
      kind: question ? "question" : "approval",
      id: a.id,
      summary: question ? a.detail.slice(0, 300) : `${a.skill} wants to ${a.action}`,
      at: a.requestedAt,
      refs: { approvalId: a.id, runRef: a.runId, action: a.action },
    };
  });
  const fromMerges: BriefingNeedsYouItem[] = awaitingMerge.map((item) => {
    const run = item.runs.at(-1);
    const number = run?.prNumber ? ` #${run.prNumber}` : "";
    const url = run?.prUrl ? ` ${run.prUrl}` : "";
    return {
      kind: "pr-merge",
      id: `${item.projectId}:${item.id}`,
      summary: `PR${number} "${item.name}" waits for your merge${url}`,
      at: run?.finishedAt ?? item.updatedAt,
      refs: { projectId: item.projectId, itemId: item.id },
      projectId: item.projectId,
    };
  });
  const fromParked: BriefingNeedsYouItem[] = parkedRuns.map((r) => ({
    kind: "parked",
    id: r.workflowRunId,
    summary: `workflow ${r.workflowId} parked${r.parkedReason ? ` (${r.parkedReason})` : ""}`,
    at: r.startedAt,
    refs: { runRef: r.workflowRunId, workflowId: r.workflowId, status: "parked" },
  }));
  // Phase 10: a parked loop (bounded effort exhausted) is a Tier-3 decision too —
  // it rides the same `parked` notification, no new kind (decision 11).
  const fromParkedLoops: BriefingNeedsYouItem[] = loopRuns
    .filter((g) => g.status === "parked")
    .map((g) => ({
      kind: "parked",
      id: g.loopRunId,
      summary: `loop ${g.loopId} parked${g.parkedReason ? ` (${g.parkedReason})` : ""}`,
      at: g.startedAt,
      refs: { runRef: g.loopRunId, loopId: g.loopId, status: "parked" },
    }));
  // M8: a dead-lettered task (dispatch exhausted its retries) needs the operator —
  // it rides the same `parked` notification (no new kind), so a repeatedly-failing
  // task surfaces in the briefing instead of dying silently in the runs feed.
  const fromDeadLetter: BriefingNeedsYouItem[] = deadLetteredTasks.map((t) => ({
    kind: "parked",
    id: t.id,
    summary: `task "${(t.title ?? t.text).slice(0, 80)}" failed repeatedly${t.error ? ` (${t.error})` : ""}`,
    at: t.createdAt,
    refs: {
      taskId: t.id,
      status: "dead-letter",
      ...(t.projectId ? { projectId: t.projectId } : {}),
    },
  }));
  // N4b: a currently-red CI is a needs-you STATE line — it exists while the state
  // lasts and disappears when the build goes green (alert-fatigue discipline: the
  // one-time notification is the N3 monitor-alert; this line never re-alerts).
  const fromRedCi: BriefingNeedsYouItem[] = ciStatuses
    .filter((s) => s.state === "red")
    .map((s) => ({
      kind: "ci-red",
      id: `${s.integrationId}--${s.adapterKind}`,
      summary: `CI red since ${s.sinceAt} — ${s.summary}`,
      at: s.sinceAt,
      refs: {
        integrationId: s.integrationId,
        ...(s.projectId ? { projectId: s.projectId } : {}),
      },
      ...(s.projectId ? { projectId: s.projectId } : {}),
    }));
  // Newest first so the most recent decision tops the list.
  // goals-mandates: every parked goal instance waits for the operator (resume or edit).
  const fromGoals: BriefingNeedsYouItem[] = goals.flatMap(({ goal, state }) =>
    Object.entries(state.instances)
      .filter(([, inst]) => inst.status === "parked")
      .map(([key, inst]) => {
        const projectId = key === "_" ? undefined : key;
        return {
          kind: "goal" as const,
          id: `${goal.id}:${key}`,
          summary: `goal "${goal.name}"${projectId ? ` (${projectId})` : ""} parked${inst.parkedReason ? ` (${inst.parkedReason})` : ""}`,
          at: state.cycle.startedAt,
          refs: { goalId: goal.id, itemId: key, ...(projectId ? { projectId } : {}) },
          ...(projectId ? { projectId } : {}),
        };
      }),
  );
  // A finished run that left manual items: surfaced once (the runs since the cursor).
  const fromTodos: BriefingNeedsYouItem[] = todoRuns.flatMap((r) =>
    r.operatorTodos
      ? [
          {
            kind: "todo" as const,
            id: r.workflowRunId,
            summary:
              `workflow ${r.workflowId} left ${r.operatorTodos.items.length} for you: ${r.operatorTodos.items.join("; ")}`.slice(
                0,
                600,
              ),
            at: runFinishedAt(r),
            refs: { runRef: r.workflowRunId, workflowId: r.workflowId },
          },
        ]
      : [],
  );
  // An open system proposal is a pending decision too. Dated by `createdAt`: `lastSeenAt` moves on
  // every producer run and would float an old proposal above a fresh approval.
  // An agent-factory proposal waits behind its own approval, already listed above: skip it.
  const listed = new Set(approvals.map((a) => a.id));
  const fromProposals: BriefingNeedsYouItem[] = proposals
    .filter((p) => !(p.provenance.approvalId && listed.has(p.provenance.approvalId)))
    .map((p) => ({
      kind: "proposal" as const,
      id: p.id,
      summary: `proposal: ${p.editedText ?? p.text}`,
      at: p.createdAt,
      refs: { itemId: p.id },
    }));
  return [
    ...fromApprovals,
    ...fromMerges,
    ...fromProposals,
    ...fromParked,
    ...fromParkedLoops,
    ...fromDeadLetter,
    ...fromRedCi,
    ...fromGoals,
    ...fromTodos,
  ].sort((a, b) => b.at.localeCompare(a.at));
}

function buildDidForYou(activity: ActivityEntry[]): BriefingDidItem[] {
  return activity
    .filter((e) => DID_KINDS.has(e.kind))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, DID_LIMIT)
    .map((e) => ({
      kind: e.kind,
      summary: e.summary,
      at: e.at,
      ...(e.refs.projectId ? { projectId: e.refs.projectId } : {}),
    }));
}

function buildWatching(
  channelItems: ChannelItem[],
  pausedLimitRuns: WorkflowRun[],
  loopRuns: LoopRun[],
  goals: GoalWithState[],
): BriefingWatchItem[] {
  const byIntegration = new Map<string, { newItems: number; lastReceivedAt?: string }>();
  for (const item of channelItems) {
    const cur = byIntegration.get(item.integrationId) ?? { newItems: 0 };
    if (item.state === "new") cur.newItems += 1;
    if (!cur.lastReceivedAt || item.receivedAt > cur.lastReceivedAt)
      cur.lastReceivedAt = item.receivedAt;
    byIntegration.set(item.integrationId, cur);
  }
  const channels: BriefingWatchItem[] = [...byIntegration.entries()]
    .map(([integrationId, v]) => ({
      integrationId,
      newItems: v.newItems,
      ...(v.lastReceivedAt ? { lastReceivedAt: v.lastReceivedAt } : {}),
    }))
    .sort((a, b) => a.integrationId.localeCompare(b.integrationId));
  // Phase 9: a run paused on the usage limit is something ZIBBY is watching, not
  // something that needs the operator — it auto-resumes. Sorted by soonest resume.
  const paused: BriefingWatchItem[] = pausedLimitRuns
    .map((r) => ({
      runRef: r.workflowRunId,
      summary: `workflow ${r.workflowId} paused on the usage limit`,
      resumeAt: r.resumeAt ?? null,
    }))
    .sort((a, b) => (a.resumeAt ?? Infinity) - (b.resumeAt ?? Infinity));
  // Phase 10: an in-flight loop (running) or a loop reflecting a maker pause are
  // things ZIBBY is working on, not decisions — surface them in "watching".
  const loops: BriefingWatchItem[] = loopRuns
    .filter((g) => g.status === "running" || g.status === "paused-limit")
    .map((g) => ({
      runRef: g.loopRunId,
      summary:
        g.status === "paused-limit"
          ? `loop ${g.loopId} paused on the usage limit`
          : `loop ${g.loopId} iterating (${(g.currentIteration ?? 0) + 1})`,
      resumeAt: g.resumeAt ?? null,
    }))
    .sort((a, b) => (a.resumeAt ?? Infinity) - (b.resumeAt ?? Infinity));
  // goals-mandates: a goal with acting/waiting instances is being worked on, not a decision.
  const activeGoals: BriefingWatchItem[] = goals.flatMap(({ goal, state }) => {
    const instances = Object.values(state.instances);
    const acting = instances.filter((i) => i.status === "acting").length;
    const waiting = instances.filter((i) => i.status === "waiting").length;
    if (acting + waiting === 0) return [];
    return [
      { goalId: goal.id, summary: `goal "${goal.name}": ${acting} acting, ${waiting} waiting` },
    ];
  });
  return [...channels, ...paused, ...loops, ...activeGoals];
}

function isFinished(e: ActivityEntry): boolean {
  return e.kind === "run-finished" || e.kind === "workflow-finished";
}

function isFailed(e: ActivityEntry): boolean {
  if (!isFinished(e)) return false;
  const status = e.refs.status;
  return status === "error" || status === "interrupted" || status === "failed";
}

/**
 * The deterministic, butler-voiced headline — the fallback when the optional
 * claude pass is skipped (tests, timeout) and the test-mode constant. English to
 * match the activity record the briefing is assembled from.
 */
export function deterministicHeadline(needsYou: BriefingNeedsYouItem[]): string {
  if (needsYou.length === 0) return "Nothing needs you.";
  const approvals = needsYou.filter((n) => n.kind === "approval").length;
  const questions = needsYou.filter((n) => n.kind === "question").length;
  const merges = needsYou.filter((n) => n.kind === "pr-merge").length;
  const parked = needsYou.filter((n) => n.kind === "parked").length;
  const redCi = needsYou.filter((n) => n.kind === "ci-red").length;
  const goals = needsYou.filter((n) => n.kind === "goal").length;
  const todos = needsYou.filter((n) => n.kind === "todo").length;
  const proposals = needsYou.filter((n) => n.kind === "proposal").length;
  const parts: string[] = [];
  if (approvals > 0) parts.push(`${approvals} ${plural(approvals, "approval", "approvals")}`);
  if (questions > 0) parts.push(`${questions} agent ${plural(questions, "question", "questions")}`);
  if (merges > 0) parts.push(`${merges} ${plural(merges, "PR", "PRs")} to merge`);
  if (parked > 0) parts.push(`${parked} parked ${plural(parked, "run", "runs")}`);
  if (redCi > 0) parts.push(`${redCi} red CI`);
  if (goals > 0) parts.push(`${goals} parked ${plural(goals, "goal", "goals")}`);
  if (todos > 0) parts.push(`${todos} ${plural(todos, "run", "runs")} with manual steps`);
  if (proposals > 0) parts.push(`${proposals} ${plural(proposals, "proposal", "proposals")}`);
  const n = needsYou.length;
  const verb = n === 1 ? "needs" : "need";
  return `${n} ${plural(n, "thing", "things")} ${verb} you — ${parts.join(", ")}.`;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** Render the briefing as the markdown body of its vault note (the prose artifact). */
export function renderBriefingMarkdown(briefing: Briefing): string {
  const lines: string[] = [`# Briefing`, "", briefing.headline, ""];

  lines.push("## Needs you");
  if (briefing.needsYou.length === 0) {
    lines.push("- Nothing needs you.");
  } else {
    for (const n of briefing.needsYou) lines.push(`- **${n.kind}** — ${n.summary}`);
  }
  lines.push("");

  lines.push("## Did for you");
  if (briefing.didForYou.length === 0) {
    lines.push("- Nothing recorded in this window.");
  } else {
    for (const d of briefing.didForYou) lines.push(`- ${d.summary}`);
  }
  lines.push("");

  if (briefing.watching.length > 0) {
    lines.push("## Watching");
    for (const w of briefing.watching) {
      if (w.summary) {
        const eta = w.resumeAt ? `, resumes ${new Date(w.resumeAt).toISOString()}` : "";
        lines.push(`- ${w.summary}${eta}`);
      } else {
        lines.push(`- ${w.integrationId}: ${w.newItems ?? 0} new`);
      }
    }
    lines.push("");
  }

  if ((briefing.departments && briefing.departments.length > 0) || briefing.selfKnowledgeDrift) {
    lines.push("## Departments");
    for (const s of briefing.departments ?? []) {
      const counts: string[] = [];
      if (s.tier3Count > 0) counts.push(`${s.tier3Count} waiting on you`);
      if (s.errorCount > 0) counts.push(`${s.errorCount} failed`);
      if (s.tier2Count > 0) counts.push(`${s.tier2Count} reported`);
      const detail = [s.state, ...counts, ...(s.note ? [s.note] : [])].join(" · ");
      lines.push(`- **${s.name}** — ${detail}`);
    }
    // NS2 F4c: Knowledge owns the second brain — its drift signal lands in the same
    // Departments section rather than a duplicate `## Memory` heading.
    if (briefing.selfKnowledgeDrift) {
      lines.push(
        "- self-knowledge note drifted from the live catalog (nightly refresh may have failed)",
      );
    }
    lines.push("");
  }

  if (briefing.securityFindings && briefing.securityFindings.length > 0) {
    lines.push("## Security");
    for (const item of briefing.securityFindings) lines.push(`- ${item}`);
    lines.push("");
  }

  if (briefing.mergeQueue && briefing.mergeQueue.length > 0) {
    lines.push("## Merge queue");
    for (const item of briefing.mergeQueue) lines.push(`- ${item}`);
    lines.push("");
  }

  if (briefing.qualityFindings && briefing.qualityFindings.length > 0) {
    lines.push("## Quality");
    for (const item of briefing.qualityFindings) lines.push(`- ${item}`);
    lines.push("");
  }

  // NS2 F6c: a stale heartbeat watcher is a warning line here — never a red
  // /health status (fail-open by design).
  if (briefing.staleWatchers && briefing.staleWatchers.length > 0) {
    lines.push("## Watchers");
    for (const item of briefing.staleWatchers) lines.push(`- ${item}`);
    lines.push("");
  }

  if (briefing.automationGaps && briefing.automationGaps.length > 0) {
    lines.push("## Gaps I noticed");
    for (const item of briefing.automationGaps) lines.push(`- ${item}`);
    lines.push("");
  }

  if (briefing.appIdeas && briefing.appIdeas.length > 0) {
    lines.push("## App ideas");
    for (const item of briefing.appIdeas) lines.push(`- ${item}`);
    lines.push("");
  }

  const c = briefing.counts;
  lines.push("## Counts");
  lines.push(
    `- ${c.runsFinished} finished · ${c.runsFailed} failed · ${c.parked} parked · ` +
      `${c.approvalsPending} approvals pending · ${c.channelItemsNew} new channel items`,
  );

  // NS2 F8c — Personal's surface-only personal sections: today's calendar agenda
  // and open reminders. Strictly additive, absent whenever both are empty;
  // per the post-F7 handoff note, new sections append after `## Counts`.
  if (briefing.personalAgenda && briefing.personalAgenda.length > 0) {
    lines.push("", "## Osobní — dnešní agenda");
    for (const item of briefing.personalAgenda) lines.push(`- ${item}`);
  }

  if (briefing.reminders && briefing.reminders.length > 0) {
    lines.push("", "## Připomínky");
    for (const item of briefing.reminders) lines.push(`- ${item}`);
  }

  if (briefing.alerts && briefing.alerts.length > 0) {
    lines.push("", "## Alerts");
    for (const a of briefing.alerts)
      lines.push(`- **${a.severity}** — ${a.summary} ([[${a.noteId}]])`);
    if (briefing.alertsMore) lines.push(`- +${briefing.alertsMore} more in the vault`);
  }

  return `${lines.join("\n")}\n`;
}

/** When a run finished: its last stage's finish (the aggregate carries no own finish time). */
export function runFinishedAt(run: WorkflowRun): string {
  return run.stageRuns.reduce(
    (t, s) => (s.finishedAt && s.finishedAt > t ? s.finishedAt : t),
    run.startedAt,
  );
}
