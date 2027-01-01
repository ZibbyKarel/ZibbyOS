import { z } from "zod";
import { IsoDateTimeSchema, RiskSchema } from "../common.schema";
import { DownloadSelectionSchema } from "../downloads/download.schema";
import { OperatorThreadReplySchema } from "../tasks/task.schema";
import { DepartmentIdSchema } from "../departments/department.schema";

/**
 * Which run kind an approval gates — so a decision can be routed to the right
 * runner. `channel` (Phase 5.3) gates a drafted reply to an inbound channel item;
 * the runId is a compound `<integrationId>/<itemId>` ref. `task` (Phase 8.1) gates
 * a budget overage: a task held over a per-engagement cap, where the runId is the
 * task id and approving it dispatches the task once, past the cap.
 */
export const ApprovalRunKindSchema = z.enum([
  "agent",
  "workflow-stage",
  "channel",
  "task",
  // Phase 10.3 (producer removed in NS2 F0a — discovery module deleted, scanner
  // retired Phase 116a). Kept for read-compat only: a pre-existing parked
  // `proposed-task` approval re-parses on read but is now unresolvable (no
  // handler dispatches it) — a logged no-op if one is ever approved/rejected.
  "proposed-task",
  // LEGACY: nothing produces it now — a `pr` output opens its PR immediately
  // (Tier-2). Kept read-compat so a run parked before that change can still be
  // decided. The runId is the workflowRunId itself (no live child); approving it
  // opens the PR, rejecting it leaves the branch work without a PR.
  "workflow-output",
  // P1-02/P1-03: a workflow run parked at a phase boundary — a phase's
  // `approval: ask` checkpoint (action `stage-approval`) or its spend cap
  // (action `spend-past-cap`). The runId is the workflowRunId (no live child);
  // approving continues the run, rejecting fails it.
  "workflow-gate",
  // The directed-task counterpart: a task whose chosen `pr` output is waiting to
  // open the PR from the finished agent/orchestrator run's branch. The runId is the
  // taskId (the durable ScheduledTask record holds the gate state — no live child);
  // approving runs the gated push, rejecting leaves the committed branch without a PR.
  "task-output",
  // The finished-day "creates a Jira task": an outbound Jira-issue create parked for
  // approval. The runId is the create-request id; approving it performs the gated POST
  // via the Jira adapter, rejecting it drops the request. Outbound write → always Tier-3.
  "jira-issue",
  // N5a "controlling the machine": a machine action (e.g. rename files in a named
  // folder) parked with its dry-run preview. The runId is the MachineActionRecord id;
  // approving executes the preview exactly once, rejecting leaves the disk untouched.
  "machine",
  // Phase 4d (Agent Factory): a deterministically-generated candidate agent (from
  // recurring orchestrator fallbacks) awaiting sign-off before it becomes
  // dispatchable. The runId is the candidate agent's id; approving flips its
  // `status` to `active` (visible immediately — read-through storage), rejecting
  // deletes the candidate file (the approval record remains as the trace).
  "agent-proposal",
  // NS2 F6a — Comms's evidence-based autonomy graduation: a (channel, category)
  // that accumulated N consecutive operator-approved (unedited) replies is proposed
  // for Tier-2 auto-send. The runId is `<integrationId>/<category>`; approving writes
  // the graduation (future replies of that category on that channel auto-send through
  // the same gate), rejecting leaves the channel at Tier-3. The graduation decision
  // is itself Tier-3 — autonomy widens only on an operator's explicit sign-off.
  "comms-graduation",
  // LEGACY (read-only): parked by the retired handoff engine. Kept so old approval
  // history still parses; nothing creates it any more and a pending one resolves as
  // a logged no-op.
  "handoff-proposal",
  // A signal-triggered automation with `approval: "ask"` matched a signal but does not
  // auto-dispatch — the runId is the parked dispatch's id (a `SignalBusService`
  // pending record). Approving dispatches the automation's target with the signal's
  // context; rejecting drops the record. Work dispatch not sanctioned by a Tier-2
  // automation → Tier-3.
  "automation-dispatch",
  // PR review learning v1: a rule distilled from review comments that has now been
  // seen TWICE on ZIBBY's own PRs. The runId is `<projectId>/<ruleId>`; approving
  // flips it to `active` (from then on it is grounded into every run of that
  // project), rejecting retires it (never proposed again, still deduped against).
  // Inbound PR text may never widen ZIBBY's behaviour by itself → always Tier-3.
  "review-rule",
  // NS2 F10 — the switchboard could not tell whose domain an autonomously-released
  // roadmap item belongs to (its top two department picks were too close to separate,
  // or the winner too weak), so instead of guessing it parked a `RoutingProposal`.
  // The runId is that proposal's id — no live child; the item itself is put back to
  // `todo` so the gate's drain stops re-attempting it. Approving releases the item to
  // the parked `pick` as an explicit target; rejecting drops the proposal and leaves
  // the item in the operator's hands (Play again, naming the department — an explicit
  // target is a hard override). Guessing a whole department wrong is the single most
  // expensive routing mistake available, so "unsure" here is Tier-3 rather than a
  // silent default.
  "routing-proposal",
  // Phase 129 P2 — a code review prepared by the `code-reviewer` agent for a PR in
  // the inbox, parked before it is posted to GitHub. The runId is the taskId (the
  // task's `prReview` holds repo/number/body); approving posts it with the
  // review event the operator picked on approve (APPROVE / REQUEST_CHANGES / COMMENT;
  // none picked → COMMENT — ZIBBY never picks one itself), rejecting discards it. Outbound write
  // in the operator's name → always Tier-3.
  "pr-review",
  // todo-11 — force-push of a PR head the `rebase-resolver` agent rebased onto its base
  // (runId = the taskId; the task's `prRebase` holds repo/head/base/headSha/worktree;
  // `detail` carries the agent's report). Recorded for every rebase: approved on the
  // spot when GitHub saw no conflict at the click and the report says `Conflicts: none`
  // (the operator's click was the decision), otherwise pending — rewriting a shared
  // branch after an agent resolved conflicts is Tier-3. Approving pushes with
  // `--force-with-lease`; rejecting discards.
  "pr-rebase",
  // PR inbox redesign — fast-forward push of commits the `fullstack-developer` agent made to
  // address a PR's unresolved review comments, then the `github-commenter` replies on the
  // addressed threads (runId = the taskId; `prAddressComments` holds repo/head/headSha/
  // worktree/replies; `detail` carries the report and the replies). Approved on the spot when
  // the report says `Addressed: all` (the click decided — Tier-2, reported), otherwise pending
  // (Tier-3, covers push and replies). Never a force-push, never resolves a thread.
  "pr-address-comments",
  "pr-fix-ci",
  // CI auto-fix — re-run the failed GitHub Actions jobs of the operator's own PR after the
  // `pr-ci-triage` workflow called the failure flaky/infra (runId = the triage taskId; action
  // `github.actions.rerun`; `detail` = verdict + report). Approved by Autonomy instead of
  // queued when it is on; rejecting discards.
  "pr-ci-rerun",
  // A goal's message to a colleague, sent as the operator (runId = `<goalId>/<instance>/<cycle>/<actionId>`;
  // `detail` = the JSON preview: recipient, channel/PR and the full text). Approving sends it once,
  // with the operator's edited `messageText` when given; rejecting drops it. Lifted only where the
  // place's `autoCommunicate` is `auto` (then no approval is created at all).
  "goal-message",
  // A directional goal's ranked proposal (runId = `<goalId>/<instance>/<cycle>`; `detail` = JSON
  // listing the candidates). Approving starts the top candidate; an `answer` naming a candidate id
  // starts that one (the operator's input only); rejecting records it. Never auto-approved.
  "goal-decision",
  // A risky tool call an opencode chat turn is HOLDING (runId = `<conversationId>/<hash16>`; `detail`
  // = the enrichment JSON with the full raw command). Approving releases that one held call once,
  // rejecting or the wait deadline refuses it. No runner: the chat plugin polls the record. Never
  // auto-approved.
  "chat",
  // A batch of file downloads waiting for the operator (runId = the batch id; `detail` lists name, size
  // and provider per file plus the folder; the live data is `GET /api/downloads/batches/:id`). Approving
  // starts the selected files once, rejecting or 24 h without a decision cancels the batch. Never
  // auto-approved.
  "download-batch",
  // Direction intake: a multi-project epic/task plan proposed from the chat
  // (`propose_roadmap_plan`). The runId is the plan id; approving creates the items and plays
  // the tasks once, rejecting marks the plan rejected. Never auto-approved.
  "roadmap-plan",
  // The chat's gated self-API change (create, body edit or delete of a recipe or registry
  // entity): runId = proposal id, action = `<router>.<route>`, `detail` = the preview.
  // Approving applies it once unless the entity moved meanwhile; never auto-approved.
  "self-api-edit",
]);
export type ApprovalRunKind = z.infer<typeof ApprovalRunKindSchema>;

/**
 * Lifecycle of an approval: created `pending`, then a human decides. `revised` =
 * "request changes" on a workflow stage checkpoint: the run is neither continued
 * nor failed — the gated phase re-runs with the operator's note (kept in `reason`).
 */
export const ApprovalStatusSchema = z.enum(["pending", "approved", "rejected", "revised"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

/**
 * todo-10 — the GitHub review event a PR review is posted with. The operator picks it
 * when signing off the review text; ZIBBY only suggests (see `suggestedReviewEvent`).
 */
export const PrReviewEventSchema = z.enum(["APPROVE", "REQUEST_CHANGES", "COMMENT"]);
export type PrReviewEvent = z.infer<typeof PrReviewEventSchema>;

/**
 * A request for human sign-off before a gated action runs. Unifies the dashboard's
 * `Approval` (`id, skill, action, detail, risk`) with the link to the paused run
 * (`runId`, `kind`) and the decision lifecycle. Persisted durably so it survives
 * polling and a backend restart. Phase 3.5 generalises this into the gate engine's
 * richer `PendingApproval` (with `steps[]`); this stays the single-human-step case.
 */
/**
 * Stored wire value of `decidedBy` when ZIBBY approved itself. The literal predates the rename
 * of "autopilot" to ZIBBY's autonomy and stays: it sits in approvals already on disk and is read
 * by older desktop builds.
 */
export const APPROVAL_DECIDED_BY_ZIBBY = "autopilot" as const;

export const ApprovalSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  kind: ApprovalRunKindSchema,
  /** The acting agent/skill name (the dashboard's `skill` field). */
  skill: z.string(),
  /** What it wants to do (e.g. "run", "git.push", "purchase"). */
  action: z.string(),
  /** Human-readable detail (e.g. the prompt). */
  detail: z.string(),
  risk: RiskSchema,
  status: ApprovalStatusSchema,
  requestedAt: IsoDateTimeSchema,
  decidedAt: IsoDateTimeSchema.optional(),
  /**
   * NS2 F3c — the owning department of the ACTING unit that raised this approval
   * (the workflow's / agent's `department`), stamped at request time by the
   * run-path callers only. Optional and additive: system-owned gates with no
   * acting unit (machine, jira-issue, channel, budget-task, agent-proposal)
   * never invent an owner, and every pre-existing approval re-parses untouched.
   * Powers the queue's per-department filter — read-only attribution, never
   * routing (decisions still route by `kind`).
   */
  department: DepartmentIdSchema.optional(),
  /**
   * Phase 127 — a link back to where this approval's gated item actually lives
   * (a Jira issue, a GitHub issue/PR, a Slack message). Stamped by the callers
   * that have an external origin: "channel" and triage-filed "jira-issue" (the
   * `ChannelItem.url`), "review-rule" (the latest PR it was seen on) and
   * "routing-proposal" (the roadmap item's `source.url`). Every other kind is
   * linked in-app from its `kind` + `runId`; a pre-existing approval re-parses untouched.
   */
  sourceUrl: z.string().optional(),
  /**
   * ZB-08/O-12 — an optional operator note on a rejection, shown in the
   * Policy history table; on a `revised` decision it is the (required) change
   * request fed back into the run. An older decided approval re-parses with it
   * simply absent.
   */
  reason: z.string().min(1).max(4000).optional(),
  /**
   * todo-10 — set on a PR-review sign-off only: a `pr-review` approval, or the final
   * `comment`-phase `workflow-gate` of a pr-review workflow. ZIBBY's preselection from
   * the review text — any `Critical:` / `Important:` / `Minor:` finding →
   * `REQUEST_CHANGES`, none → `APPROVE`. A suggestion only: it takes effect solely
   * through the operator's approve. Its presence is what shows the review-type picker.
   */
  suggestedReviewEvent: PrReviewEventSchema.optional(),
  /** todo-10 — the review event the operator chose on approve; absent → posted as `COMMENT`. */
  reviewEvent: PrReviewEventSchema.optional(),
  /** The operator's edited PR-review document, replacing the agent's on approve (PR-review gate only). */
  reviewDocument: z.string().max(60_000).optional(),
  /** todo-36 — the operator discarded ZIBBY's review: `reviewDocument` (possibly blank) is posted as-is. */
  ownReview: z.literal(true).optional(),
  /** The operator's edited text of a goal message, sent instead of the draft (goal-message only). */
  messageText: z.string().max(4000).optional(),
  /** The thread replies the operator approved (pr-address-comments push approval). */
  replies: z.array(OperatorThreadReplySchema).max(100).optional(),
  /** The files the operator picked (download-batch only); absent = every proposed one. */
  selectedItemIds: DownloadSelectionSchema.shape.selectedItemIds,
  /** The folder the operator changed the batch to (download-batch only). */
  destination: DownloadSelectionSchema.shape.destination,
  /** Phase 4 — set to `"autopilot"` when ZIBBY approved it itself (no operator click); kept for stored approvals. */
  decidedBy: z.literal(APPROVAL_DECIDED_BY_ZIBBY).optional(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

/** The intent action an agent's `ask_operator` MCP call is classified as. */
export const OPERATOR_QUESTION_ACTION = "operator.question" as const;

/** Body accepted by `answerApproval` — the operator's answer to an agent's question. */
export const AnswerApprovalSchema = z.object({ answer: z.string().trim().min(1).max(4000) });
export type AnswerApprovalInput = z.infer<typeof AnswerApprovalSchema>;
