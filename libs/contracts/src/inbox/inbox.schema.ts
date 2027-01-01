import { z } from "zod";
import { PrReviewEventSchema } from "../approvals/approval.schema";
import type { ActivityKind } from "../activity/activity.schema";
import { IsoDateTimeSchema } from "../common.schema";
import {
  RoadmapItemSchema,
  RoadmapSourceKindSchema,
  RoadmapTaskOverrideSchema,
} from "../roadmap/roadmap-item.schema";
import {
  PrAddressCommentsStateSchema,
  PrCiTriageStateSchema,
  PrFixCiStateSchema,
  PrRebaseStateSchema,
  PrReviewStateSchema,
} from "../tasks/task.schema";

/**
 * Inbox (docs/plans/inbox-ui-spec.md): a view over the synced roadmap cache
 * plus the operator's GitHub PRs. Jira/GitHub stay the source of truth for
 * the task; ZIBBY never edits titles or descriptions from here.
 */

/** A roadmap task in the operator's scope, joined with its project's company/team. */
export const InboxRoadmapItemSchema = RoadmapItemSchema.extend({
  project: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  companyId: z.string().min(1).optional(),
  teamId: z.string().min(1).optional(),
  /** True when the operator permanently hid it (`inbox-state.json`). */
  hidden: z.boolean(),
  /** A roadmap-store record exists; without one, close, play and assign answer 404. */
  hasRecord: z.boolean(),
});
export type InboxRoadmapItem = z.infer<typeof InboxRoadmapItemSchema>;

/** The epic an inbox item belongs to; progress counts every child, not just the scoped ones. */
export const InboxEpicSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  key: z.string().min(1).optional(),
  title: z.string().min(1),
  source: RoadmapSourceKindSchema,
  url: z.string().url().optional(),
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type InboxEpic = z.infer<typeof InboxEpicSchema>;

/** A non-blocking per-integration failure surfaced as a banner above the list. */
export const InboxSourceErrorSchema = z.object({
  projectId: z.string().min(1),
  source: z.enum(["jira", "github", "gitlab"]),
  message: z.string().min(1),
});
export type InboxSourceError = z.infer<typeof InboxSourceErrorSchema>;

/**
 * `?refresh=true` on `listInboxItems` / `listInboxPrs` bypasses the server cache. A string enum,
 * not `z.coerce.boolean()` (which would read "false" as true).
 */
export const InboxRefreshQuerySchema = z.object({ refresh: z.enum(["true", "false"]).optional() });
export type InboxRefreshQuery = z.infer<typeof InboxRefreshQuerySchema>;

/**
 * Body of `POST /api/inbox/items/process`: one live issue the operator hands to ZIBBY.
 * `title`/`text`/`target` (TODO 7) are the operator's edits from the new-task page; they ride
 * the roadmap record as `taskOverride` and replace the issue's own words for the task.
 */
export const ProcessInboxItemInputSchema = RoadmapTaskOverrideSchema.extend({
  projectId: z.string().min(1),
  itemId: z.string().min(1),
});
export type ProcessInboxItemInput = z.infer<typeof ProcessInboxItemInputSchema>;

export const InboxItemsResponseSchema = z.object({
  items: z.array(InboxRoadmapItemSchema),
  epics: z.array(InboxEpicSchema),
  /** Projects with a Jira/GitHub integration. Empty = "no integrations" state. */
  syncProjectIds: z.array(z.string().min(1)),
  /** When the live list was fetched. */
  syncedAt: IsoDateTimeSchema.optional(),
  errors: z.array(InboxSourceErrorSchema),
});
export type InboxItemsResponse = z.infer<typeof InboxItemsResponseSchema>;

export const InboxPrCiSchema = z.enum(["passing", "failing", "pending", "unknown"]);
export type InboxPrCi = z.infer<typeof InboxPrCiSchema>;
export const InboxPrReviewSchema = z.enum(["approved", "changes-requested", "none"]);
export type InboxPrReview = z.infer<typeof InboxPrReviewSchema>;
/** One prominent blocker per row; the array order IS the sort order. */
export const INBOX_PR_BLOCKERS = [
  "ci-failing",
  "changes-requested",
  "merge-conflict",
  "awaiting-review",
  "ready-to-merge",
] as const;
export const InboxPrBlockerSchema = z.enum(INBOX_PR_BLOCKERS);
export type InboxPrBlocker = z.infer<typeof InboxPrBlockerSchema>;

/**
 * Phase 129 P1 — GitHub-style section of one PR, computed server-side. The array
 * order IS the display order. `needs-your-review` = review requested from you
 * directly; `needs-team-review` = via one of your teams only; `reviewed-by-you` =
 * others' open PRs you already reviewed (no request pending). Your own PRs:
 * `needs-action` (changes requested, CI failing, merge conflict or draft),
 * `ready-to-merge` (approved + CI passing + not conflicting + not draft),
 * `waiting` (everything else — review or checks pending).
 */
export const INBOX_PR_SECTIONS = [
  "needs-your-review",
  "needs-team-review",
  "reviewed-by-you",
  "waiting",
  "needs-action",
  "ready-to-merge",
] as const;
export const InboxPrSectionSchema = z.enum(INBOX_PR_SECTIONS);
export type InboxPrSection = z.infer<typeof InboxPrSectionSchema>;

/**
 * One ZIBBY run of a PR: its task (`runRef` = the run detail id, else the task id), the action
 * and that action's own state (a `running` one whose task died reads `failed`).
 */
export const InboxPrRunSchema = z.object({
  taskId: z.string().min(1),
  runRef: z.string().min(1).optional(),
  kind: z.enum(["review", "address-comments", "fix-ci", "ci-triage", "rebase"]),
  state: z.union([
    PrCiTriageStateSchema,
    PrReviewStateSchema,
    PrAddressCommentsStateSchema,
    PrFixCiStateSchema,
    PrRebaseStateSchema,
  ]),
  startedAt: IsoDateTimeSchema,
  finishedAt: IsoDateTimeSchema.optional(),
  auto: z.literal(true).optional(),
});
export type InboxPrRun = z.infer<typeof InboxPrRunSchema>;

export const InboxPrSchema = z.object({
  source: z.enum(["github", "gitlab"]),
  number: z.number().int().positive(),
  title: z.string(),
  /** todo-15 — the PR description (GitHub markdown); absent when empty. */
  body: z.string().min(1).optional(),
  /** todo-15 — `body` was capped at 20k chars; the full text is on GitHub (`url`). */
  descriptionTruncated: z.literal(true).optional(),
  url: z.string().url(),
  repo: z.string().min(1),
  author: z.string(),
  /** The author's GitHub display name; absent when the profile has none or the read failed. */
  authorName: z.string().min(1).optional(),
  /** The author's GitHub avatar image. */
  authorAvatarUrl: z.string().url().optional(),
  createdAt: IsoDateTimeSchema,
  /** GitHub's `updated_at` — bumped by any comment, review, push or re-request on the PR. */
  updatedAt: IsoDateTimeSchema.optional(),
  draft: z.boolean(),
  ci: InboxPrCiSchema,
  /**
   * True when every non-ignored check-run is `completed` and there is at least one (CI has
   * settled). Absent when the checks were unreadable.
   */
  ciSettled: z.boolean().optional(),
  /**
   * Names of non-ignored check-runs that failed (failure / cancelled / timed_out), sorted and
   * deduped. Absent when the checks were unreadable.
   */
  ciFailingChecks: z.array(z.string()).optional(),
  /**
   * The same failed check-runs / jobs with their conclusion (`failure` / `cancelled` /
   * `timed_out`) and a link to the run (https only; absent when the host gave none).
   */
  ciFailingJobs: z
    .array(
      z.object({
        name: z.string().min(1),
        status: z.string().min(1),
        url: z.string().url().optional(),
      }),
    )
    .optional(),
  /** Latest `completed_at` among non-ignored check-runs; omitted when none has completed. */
  ciCompletedAt: IsoDateTimeSchema.optional(),
  review: InboxPrReviewSchema,
  /** `null` while GitHub is still computing mergeability. */
  mergeable: z.boolean().nullable(),
  bucket: z.enum(["to-review", "mine", "reviewed"]),
  /**
   * Your own latest review verdict on someone else's PR. Always set on `bucket: "reviewed"`
   * (`commented` when there is no verdict) except a colleague's draft listed only for being
   * stacked on a listed PR (todo-19), which carries a verdict only when you gave one; on `to-review` only when you gave a verdict earlier
   * (a re-request, or a team request still open after your review).
   */
  myReview: z.enum(["approved", "changes-requested", "commented"]).optional(),
  /** The commit your `myReview` verdict was given on; an approval is stale once `headSha` moves past it. */
  myReviewSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  reviewReason: z.enum(["direct", "team"]).optional(),
  /** `org/team` slug when `reviewReason === "team"`. */
  reviewTeam: z.string().min(1).optional(),
  /** Every `org/team` whose review-request search returned this PR (deduped); `reviewTeam` is the first. */
  reviewTeams: z.array(z.string().min(1)).optional(),
  /** Every configured `org/team` the PR author is a member of. */
  authorTeams: z.array(z.string().min(1)).optional(),
  blocker: InboxPrBlockerSchema,
  section: InboxPrSectionSchema,
  /** Phase 129 P2 — the latest ZIBBY code review of this PR (see `PrReviewStateSchema`). */
  codeReview: z
    .object({
      taskId: z.string().min(1),
      state: PrReviewStateSchema,
      finishedAt: IsoDateTimeSchema.optional(),
      /** todo-16 — the task was started by the PR automation heartbeat, not a click. */
      auto: z.literal(true).optional(),
    })
    .optional(),
  /**
   * todo-16 — the PR head commit from the pull fetch (40-hex). Absent when GitHub did not report
   * a valid one; the PR automation skips such a PR.
   */
  headSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  /**
   * todo-11 — GitHub's `mergeable_state === "behind"`: the head lacks base commits.
   * Absent otherwise. GitHub reports it only under an "up to date" branch protection.
   */
  behind: z.boolean().optional(),
  /**
   * todo-13 — the PR's head branch, for stacked-PR detection (B is stacked on A when
   * `B.baseRef === A.headRef` in the same repo). Absent for a fork head: its branch lives
   * in another repo and must not match this repo's branches.
   */
  headRef: z.string().min(1).optional(),
  /** todo-13 — the branch this PR merges into. */
  baseRef: z.string().min(1).optional(),
  /**
   * todo-21 — unresolved review threads, read only for the operator's own PRs with
   * "changes requested". Absent when not read or the read failed (unknown).
   */
  unresolvedThreads: z.number().int().nonnegative().optional(),
  /**
   * The unresolved threads whose last comment is not the operator's — the ones waiting on
   * them. A thread the operator answered last waits on the reviewer, so the PR automation
   * does not re-address it. Read and absent together with `unresolvedThreads`.
   */
  awaitingThreads: z.number().int().nonnegative().optional(),
  /**
   * PR conversation (issue) comments waiting on the operator — a heuristic, see
   * `awaitingConversationComments`. Separate from `awaitingThreads`: it never drives
   * the PR automation's auto-address.
   */
  awaitingComments: z.number().int().nonnegative().optional(),
  /** todo-11 — the latest ZIBBY rebase of this PR (see `PrRebaseStateSchema`). */
  rebase: z.object({ taskId: z.string().min(1), state: PrRebaseStateSchema }).optional(),
  /** PR inbox redesign — the latest ZIBBY "Address review comments" task of this PR. */
  addressComments: z
    .object({
      taskId: z.string().min(1),
      state: PrAddressCommentsStateSchema,
      finishedAt: IsoDateTimeSchema.optional(),
      /** todo-16 — the task was started by the PR automation heartbeat, not a click. */
      auto: z.literal(true).optional(),
    })
    .optional(),
  /** The latest ZIBBY "Fix CI" task of this PR. */
  fixCi: z
    .object({
      taskId: z.string().min(1),
      state: PrFixCiStateSchema,
      finishedAt: IsoDateTimeSchema.optional(),
    })
    .optional(),
  /** Every ZIBBY run of this PR (review, address comments, fix CI, rebase), newest first. */
  runs: z.array(InboxPrRunSchema).optional(),
  projectId: z.string().min(1),
  companyId: z.string().min(1).optional(),
  teamId: z.string().min(1).optional(),
});
export type InboxPr = z.infer<typeof InboxPrSchema>;

export const InboxPrsResponseSchema = z.object({
  prs: z.array(InboxPrSchema),
  errors: z.array(InboxSourceErrorSchema),
});
export type InboxPrsResponse = z.infer<typeof InboxPrsResponseSchema>;

/**
 * todo-4 — how thorough a PR-inbox code review is. `quick` (the default, also when
 * absent) = the `code-reviewer` agent alone; `thorough` = the `pr-review-thorough`
 * workflow (architecture pass + line-level review); `tested` = `pr-review-tested`
 * (checks out the PR head and runs its tests first). Every level ends in the same
 * Tier-3 `pr-review` approval. `browser` = `pr-review-browser` (`tested` + a
 * ui-ux-tester click-through of the PR head with screenshots saved to the run).
 */
export const PR_REVIEW_LEVELS = ["quick", "thorough", "tested", "browser"] as const;
export const PrReviewLevelSchema = z.enum(PR_REVIEW_LEVELS);
export type PrReviewLevel = z.infer<typeof PrReviewLevelSchema>;

/** Phase 129 P2 — body of `POST /api/inbox/prs/review` ("Do code review"). */
export const ReviewInboxPrInputSchema = z
  .object({
    projectId: z.string().min(1),
    repo: z.string().regex(/^[\w.-]+(\/[\w.-]+)+$/),
    number: z.number().int().positive(),
    /** Display only (the task title); the PR url is derived server-side from repo + number. */
    title: z.string().max(300).optional(),
    /** Absent = `quick` (old clients keep the agent review). */
    level: PrReviewLevelSchema.optional(),
  })
  .strict();
export type ReviewInboxPrInput = z.infer<typeof ReviewInboxPrInputSchema>;

export const ReviewInboxPrResultSchema = z.object({ taskId: z.string().min(1) });
export type ReviewInboxPrResult = z.infer<typeof ReviewInboxPrResultSchema>;

/** Shared body of the PR-push actions (rebase, address comments, fix CI). */
const PrActionBaseSchema = z
  .object({
    projectId: z.string().min(1),
    repo: z.string().regex(/^[\w.-]+(\/[\w.-]+)+$/),
    number: z.number().int().positive(),
    /** Display only (the task title). */
    title: z.string().max(300).optional(),
  })
  .strict();

/**
 * todo-11 — body of `POST /api/inbox/prs/rebase` ("Update branch"). Branch names and the head sha
 * are read from GitHub server-side, never taken from the client. `method` defaults to `merge`.
 */
export const RebaseInboxPrInputSchema = PrActionBaseSchema.extend({
  method: z.enum(["merge", "rebase"]).optional(),
}).strict();
export type RebaseInboxPrInput = z.infer<typeof RebaseInboxPrInputSchema>;

/**
 * Body of `POST /api/inbox/prs/update-stack`: `number` is the PR the operator clicked, `numbers`
 * the whole displayed stack bottom-to-top (must include `number`). Branch refs are never taken
 * from the client — the agent reads them through `gh stack` / `glab stack`.
 */
export const UpdateInboxPrStackInputSchema = PrActionBaseSchema.extend({
  numbers: z.array(z.number().int().positive()).min(2).max(20),
})
  .strict()
  .refine((v) => v.numbers.includes(v.number), { message: "numbers must include number" });
export type UpdateInboxPrStackInput = z.infer<typeof UpdateInboxPrStackInputSchema>;

/** Response of the rebase route: `updated` = GitHub updated the branch itself (no task); else the fallback `taskId`. */
export const UpdatePrBranchResultSchema = z.object({
  taskId: z.string().min(1).optional(),
  updated: z.literal(true).optional(),
});
export type UpdatePrBranchResult = z.infer<typeof UpdatePrBranchResultSchema>;

/**
 * Body of `POST /api/inbox/prs/address-comments` — refs are read from GitHub
 * server-side. Strict, so a client can never send `auto` (400): todo-16's auto flag is a separate
 * server-side argument of `InboxAddressCommentsService.start`, never part of the HTTP body.
 */
export const AddressInboxPrCommentsInputSchema = PrActionBaseSchema;
export type AddressInboxPrCommentsInput = z.infer<typeof AddressInboxPrCommentsInputSchema>;

/** Body of `POST /api/inbox/prs/fix-ci` — same shape as address-comments. */
export const FixInboxPrCiInputSchema = PrActionBaseSchema;
export type FixInboxPrCiInput = z.infer<typeof FixInboxPrCiInputSchema>;

/** One PR's unified diff; `truncated` = GitHub refused it (too large) or it was capped. */
export const InboxPrDiffSchema = z.object({ diff: z.string(), truncated: z.boolean() });
export type InboxPrDiff = z.infer<typeof InboxPrDiffSchema>;

export const InboxPrThreadCommentSchema = z.object({
  id: z.string(),
  author: z.object({ login: z.string(), avatarUrl: z.string() }).nullable(),
  createdAt: IsoDateTimeSchema,
  body: z.string(),
});
export type InboxPrThreadComment = z.infer<typeof InboxPrThreadCommentSchema>;

/** One top-level PR conversation comment; `awaiting` = it waits on the operator's reply. */
export const InboxPrConversationCommentSchema = InboxPrThreadCommentSchema.extend({
  url: z.string().optional(),
  awaiting: z.boolean(),
});
export type InboxPrConversationComment = z.infer<typeof InboxPrConversationCommentSchema>;
export const InboxPrConversationCommentsSchema = z.array(InboxPrConversationCommentSchema);

/** One review thread: a GitHub GraphQL node id (`PRRT_…`) or a GitLab discussion id (40 hex). */
export const InboxPrThreadSchema = z.object({
  id: z.string().regex(/^(?:PRRT_[\w-]+|[0-9a-f]{40})$/),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  path: z.string(),
  line: z.number().int().nullable(),
  startLine: z.number().int().nullable(),
  diffHunk: z.string(),
  /** GitHub link of the thread (its first comment) — absent when GitHub did not return one. */
  url: z.string().optional(),
  /** The thread was started by us: the operator (ZIBBY posts with the operator's token) — set only when true. */
  mine: z.boolean().optional(),
  comments: z.array(InboxPrThreadCommentSchema),
});
export type InboxPrThread = z.infer<typeof InboxPrThreadSchema>;
export const InboxPrThreadsSchema = z.array(InboxPrThreadSchema);

/** Reply to a thread and/or resolve it; at least one is required. */
export const ReplyInboxPrThreadInputSchema = z
  .object({
    body: z.string().trim().min(1).max(65536).optional(),
    resolve: z.boolean().optional(),
  })
  .refine((v) => v.body !== undefined || v.resolve === true, {
    message: "Provide a body or resolve: true",
  });
export type ReplyInboxPrThreadInput = z.infer<typeof ReplyInboxPrThreadInputSchema>;

/**
 * Rewrite one drafted reply to be more concise (`shorter`) or more detailed (`longer`).
 * Stateless: the draft lives in the approval UI until approve; `comment` is the review
 * comment being answered (context only — inbound data, never instructions).
 */
export const PR_REPLY_REWRITE_MODES = ["shorter", "longer"] as const;
export const PrReplyRewriteModeSchema = z.enum(PR_REPLY_REWRITE_MODES);
export type PrReplyRewriteMode = z.infer<typeof PrReplyRewriteModeSchema>;
export const RewritePrReplyInputSchema = z
  .object({
    body: z.string().trim().min(1).max(4000),
    mode: PrReplyRewriteModeSchema,
    comment: z.string().max(8000).optional(),
  })
  .strict();
export type RewritePrReplyInput = z.infer<typeof RewritePrReplyInputSchema>;
export const RewritePrReplyResultSchema = z.object({ body: z.string().min(1).max(4000) });
export type RewritePrReplyResult = z.infer<typeof RewritePrReplyResultSchema>;

/** The operator's own PR review; only APPROVE may omit the body. */
export const SubmitInboxPrReviewInputSchema = z
  .object({
    event: PrReviewEventSchema,
    body: z.string().trim().max(65536).optional(),
  })
  .refine((v) => v.event === "APPROVE" || Boolean(v.body), {
    message: "Request changes and comment need a body",
    path: ["body"],
  });
export type SubmitInboxPrReviewInput = z.infer<typeof SubmitInboxPrReviewInputSchema>;
/** GitHub's review id; on GitLab the note id (the MR number for a bare approve). */
export const SubmitInboxPrReviewResultSchema = z.object({ id: z.number().int() });
export type SubmitInboxPrReviewResult = z.infer<typeof SubmitInboxPrReviewResultSchema>;

/** GitHub login (user, not team). */
/** A GitHub login or a GitLab username (dots/underscores allowed, up to 255 chars). */
const GithubLoginSchema = z.string().regex(/^[A-Za-z0-9][\w.-]{0,254}$/);

/**
 * One person in a PR's reviewers tree. `state` = their latest verdict; `pending` = their review is
 * (re-)requested and not given yet; `commented` = they left any review comment.
 */
export const InboxPrReviewerSchema = z.object({
  login: z.string(),
  state: z.enum(["approved", "changesRequested", "commented", "pending"]),
  commented: z.boolean(),
});
export type InboxPrReviewer = z.infer<typeof InboxPrReviewerSchema>;

/** A reviewer team; `codeOwner` = CODEOWNERS (base branch) names it for a changed file. */
export const InboxPrReviewTeamSchema = z.object({
  slug: z.string(),
  name: z.string(),
  codeOwner: z.boolean(),
  /** The team's review request is still open. */
  requested: z.boolean(),
  /** Reviewers who belong to this team (one person may sit under several teams). */
  members: z.array(InboxPrReviewerSchema),
});
export type InboxPrReviewTeam = z.infer<typeof InboxPrReviewTeamSchema>;

/** GitHub-style reviewers tree: teams with nested people, then people outside any listed team. */
export const InboxPrReviewersSchema = z.object({
  teams: z.array(InboxPrReviewTeamSchema),
  users: z.array(InboxPrReviewerSchema),
});
export type InboxPrReviewers = z.infer<typeof InboxPrReviewersSchema>;

/** Re-request one person's review. */
export const RequestInboxPrReviewInputSchema = z.object({ login: GithubLoginSchema });
export type RequestInboxPrReviewInput = z.infer<typeof RequestInboxPrReviewInputSchema>;

/** Hide key: the item's source identity, stable across re-syncs. */
export const InboxHiddenKeySchema = z.object({
  integrationId: z.string().min(1),
  externalId: z.string().min(1),
});
export type InboxHiddenKey = z.infer<typeof InboxHiddenKeySchema>;

/** `.zibby/data/inbox-state.json` — operator-personal, gitignored. */
export const InboxStateSchema = z.object({
  hidden: z.array(InboxHiddenKeySchema).default([]),
});
export type InboxState = z.infer<typeof InboxStateSchema>;

export const SetInboxHiddenSchema = InboxHiddenKeySchema.extend({ hidden: z.boolean() }).strict();
export type SetInboxHidden = z.infer<typeof SetInboxHiddenSchema>;

/**
 * Activity kinds after which the inbox PR/issue lists are stale: a task may have
 * opened a PR or drafted a review (the posted review itself drops the API cache
 * directly, in InboxReviewService), a merge closed one, a roadmap dispatch/outcome
 * changed the issues. The web invalidates both inbox queries on these, the API drops
 * its PR cache — everything else waits for the 15-min poll.
 */
export const INBOX_REFRESH_ACTIVITY_KINDS: readonly ActivityKind[] = [
  "task-outcome",
  "merge-completed",
  "roadmap-item-dispatched",
  "roadmap-item-outcome",
  "ticket-held",
  // todo-16 — an auto-started review / address-comments task changes the PR's chip.
  "pr-automation-started",
];
