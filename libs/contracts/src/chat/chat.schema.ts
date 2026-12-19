import { z } from "zod";
import { AiEngineSchema, MODEL_TIERS, ModelTierSchema } from "../ai-providers/ai-providers.schema";
import { BriefingSchema } from "../briefing/briefing.schema";
import {
  AgentTaskTargetSchema,
  AttachmentSchema,
  DepartmentTaskTargetSchema,
  TaskTargetSchema,
  WorkflowTaskTargetSchema,
} from "../tasks/task.schema";
import { ApprovalStatusSchema } from "../approvals/approval.schema";
import { IntendedActionSchema } from "../gates/gate.schema";
import { CanvasIdSchema } from "../canvas/canvas.schema";
import { CompanyIdSchema } from "../companies/company.schema";
import { DownloadIdSchema } from "../downloads/download.schema";
import { ProjectIdSchema } from "../projects/project.schema";
import { SkillIdSchema } from "../skills/skill.schema";
import { TeamIdSchema } from "../teams/team.schema";

/**
 * D-020 — the restricted subset of {@link TaskTargetSchema} a chat `@mention` may
 * name: a real, dispatchable agent/workflow, or a named department — never a loop,
 * a chain, or the synthetic orchestrator (none of those are something the operator
 * "addresses" in a turn the way they address a unit that can pick up work).
 */
export const ChatMentionTargetSchema = z.discriminatedUnion("kind", [
  AgentTaskTargetSchema,
  DepartmentTaskTargetSchema,
  WorkflowTaskTargetSchema,
]);
export type ChatMentionTarget = z.infer<typeof ChatMentionTargetSchema>;

/** D-020 — at most this many units addressed in one turn. */
export const MAX_CHAT_MENTIONS = 8;

/**
 * Chat (chat-first conversational layer, replaces the Voice UI). The operator
 * talks to ZIBBY in one ongoing thread; a single `claude` turn with tool-use
 * decides whether to answer, ask, or act. Files are the source of truth: the
 * transcript is an append-only JSONL log, the live tokens stream over SSE.
 */

export const ChatRoleSchema = z.enum(["user", "assistant"]);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

/**
 * The operator-selectable conversational personality. Only ZIBBY's *tone* changes
 * between these — the answer/ask/act governor (`CHAT_GOVERNOR_PROMPT`, guarded by
 * `chat-dispatch.eval.test`) is constant across all of them. Stored on the
 * file-backed `SystemConfig` (`chatPersona`); read at turn time so a change applies
 * to the next conversation without a restart.
 *
 * - `jarvis`  — the default butler: warm, dry wit, predictive, Czech-primary.
 * - `concise` — minimal words, no pleasantries, straight to the point.
 * - `formal`  — neutral and professional, no humour.
 */
export const ChatPersonaSchema = z.enum(["jarvis", "concise", "formal"]);
export type ChatPersona = z.infer<typeof ChatPersonaSchema>;

/**
 * An operator-authored personality (todo-23), stored on `SystemConfig.customPersonas`.
 * Its `prompt` replaces the built-in tone block only; the governor stays constant.
 * Ids are `custom-<base36 timestamp>`, minted by the web client.
 */
export const CustomPersonaSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(60),
  prompt: z.string().trim().min(1).max(4000),
});
export type CustomPersona = z.infer<typeof CustomPersonaSchema>;

/** Kinds of inline card ("chat widget") ZIBBY can drop into the thread. */
export const CHAT_WIDGET_KINDS = [
  "run",
  "runs",
  "prs",
  "issues",
  "approvals",
  "briefing",
  "mentions",
  "project-status",
  "ci",
  "todo",
  "pr-replies",
  "canvas",
  "web",
  "downloads",
] as const;
export const ChatWidgetKindSchema = z.enum(CHAT_WIDGET_KINDS);
export type ChatWidgetKind = z.infer<typeof ChatWidgetKindSchema>;

/** Most thread replies one `pr-replies` card proposes. */
export const MAX_CHAT_PR_REPLIES = 50;

/** One proposed reply on a review thread: a body, a resolve, or both. */
export const ChatPrReplyDraftSchema = z
  .object({
    /** GitHub review thread node id, or a GitLab discussion id. */
    threadId: z.string().regex(/^(?:PRRT_[\w-]+|[0-9a-f]{40})$/),
    body: z.string().trim().max(4000).optional(),
    resolve: z.boolean().optional(),
  })
  .refine((v) => !!v.body || v.resolve === true, { message: "Provide a body or resolve: true" });
export type ChatPrReplyDraft = z.infer<typeof ChatPrReplyDraftSchema>;

/** Most rows a list widget shows in the thread. */
export const MAX_CHAT_WIDGET_ROWS = 10;

/** An absolute http(s) URL — the only kind a chat browser card may open. */
export const HttpUrlSchema = z
  .string()
  .max(2048)
  .refine(
    (v) => {
      try {
        return ["http:", "https:"].includes(new URL(v).protocol);
      } catch {
        return false;
      }
    },
    { message: "Only http(s) URLs" },
  );

/** Id of a file registered for the chat file panel (16 hex chars). */
export const ChatFileIdSchema = z.string().regex(/^[0-9a-f]{16}$/);
export type ChatFileId = z.infer<typeof ChatFileIdSchema>;

/** Largest text the file panel may write back (equals the viewer's read limit, 1 MiB). */
export const CHAT_FILE_WRITE_LIMIT = 1_048_576;
/** `PUT /api/files/:fileId` body: the new full text of a markdown / plain-text file. */
export const ChatFileWriteBodySchema = z.object({ text: z.string().max(CHAT_FILE_WRITE_LIMIT) });
export type ChatFileWriteBody = z.infer<typeof ChatFileWriteBodySchema>;

/** An in-app path: starts with `/`, not `//` or `/\`, no backslash, no whitespace. */
export const InternalPathSchema = z
  .string()
  .max(512)
  .regex(/^\/(?![\/\\])[^\\\s]*$/);

const widgetBase = {
  /** Optional heading override; the card has a localized default per kind. */
  title: z.string().min(1).max(120).optional(),
};
const widgetList = {
  ...widgetBase,
  /** Narrow the list to one project; omitted = across all projects. */
  projectId: ProjectIdSchema.optional(),
  limit: z.number().int().min(1).max(MAX_CHAT_WIDGET_ROWS).optional(),
};

/**
 * An inline, interactive card in the chat thread — a simplified dashboard
 * widget. It is a REFERENCE (kind + ids/filters), never a data snapshot: the
 * card loads live data through the same queries the dashboard uses, so files
 * stay the source of truth and a card in an old transcript is still current.
 */
export const ChatWidgetSchema = z.discriminatedUnion("kind", [
  /** One run, living card (state, stages, link to detail). */
  z.object({ kind: z.literal("run"), runRef: z.string().min(1).max(256), ...widgetBase }),
  /** Recent / active runs. */
  z.object({ kind: z.literal("runs"), ...widgetList }),
  /** Open pull requests (mine + review requests). */
  z.object({ kind: z.literal("prs"), ...widgetList }),
  /** Open issues assigned to / reported by the operator. */
  z.object({ kind: z.literal("issues"), ...widgetList }),
  /** Pending approvals with inline approve / reject. */
  z.object({ kind: z.literal("approvals"), ...widgetList }),
  /** The latest briefing, condensed. */
  z.object({ kind: z.literal("briefing"), ...widgetBase }),
  /** Mentions / inbox items waiting on the operator. */
  z.object({ kind: z.literal("mentions"), ...widgetList }),
  /** Project health at a glance. */
  z.object({ kind: z.literal("project-status"), ...widgetList }),
  /** Latest CI runs; a red run offers "fix it". */
  z.object({ kind: z.literal("ci"), ...widgetList }),
  /**
   * A project's vault TODO.md items: tick one done, or play it to start the task. `projectId`
   * absent = the card offers a project select.
   */
  z.object({ kind: z.literal("todo"), ...widgetList }),
  /**
   * File downloads: one batch (selection, folder and approve while it is a proposal, progress after
   * that), or without `batchId` the recent ones. Dropped by `propose_downloads`.
   */
  z.object({
    kind: z.literal("downloads"),
    batchId: DownloadIdSchema.optional(),
    ...widgetBase,
  }),
  /**
   * Replies ZIBBY proposes on a PR's review threads. The one widget that carries data, not
   * only a reference: the drafts ARE the proposal. The threads themselves load live; the
   * operator edits each draft and sends it (that click is the approval) — nothing is posted
   * by showing the card.
   */
  z.object({
    kind: z.literal("pr-replies"),
    ...widgetBase,
    /** `owner/repo` (GitLab: the project path) and the PR / MR number. */
    repo: z.string().min(1).max(256),
    number: z.number().int().positive(),
    url: z.string().url(),
    replies: z.array(ChatPrReplyDraftSchema).min(1).max(MAX_CHAT_PR_REPLIES),
  }),
  /**
   * A published canvas (an HTML page beside the chat). A reference like the others — the
   * page is served by the canvas listener. Emitted only by `publish_canvas`, never `show_widget`.
   */
  z.object({
    kind: z.literal("canvas"),
    id: CanvasIdSchema,
    version: z.number().int().min(1),
    title: z.string().min(1).max(120),
  }),
  /**
   * A web page to look at next to the chat. Emitted only by `open_url`, never `show_widget`.
   * http/https only — the desktop app shows it in its own browser view, anything else gets a link.
   */
  z.object({ kind: z.literal("web"), url: HttpUrlSchema, ...widgetBase }),
  /**
   * A local file shown in the side panel. Emitted only by `show_file`, never `show_widget`.
   */
  z.object({
    kind: z.literal("file"),
    fileId: ChatFileIdSchema,
    path: z.string().min(1).max(1024),
    ...widgetBase,
  }),
  /**
   * A local folder browsed in the side panel. Emitted only by `show_folder`, never `show_widget`;
   * the panel lists it live through `GET /api/folders`.
   */
  z.object({ kind: z.literal("folder"), path: z.string().min(1).max(1024), ...widgetBase }),
  /**
   * An internal ZibbyOS page shown in the side panel. Emitted only by `open_page`, never `show_widget`.
   */
  z.object({ kind: z.literal("page"), path: InternalPathSchema, ...widgetBase }),
  /**
   * One held chat tool call awaiting Approve / Reject (a `kind:"chat"` approval). A reference like
   * the others: the card loads the approval live. Emitted only by the chat gate, never `show_widget`.
   */
  z.object({ kind: z.literal("approval"), approvalId: z.string().min(1).max(256), ...widgetBase }),
]);
export type ChatWidget = z.infer<typeof ChatWidgetSchema>;

/** The chat gate check: the opencode chat plugin asks whether a classified tool call may run. */
export const ChatGateCheckBodySchema = z.object({
  tool: z.string().min(1).max(256),
  input: z.unknown(),
  /** sha256 hex of `tool + "\0" + JSON.stringify(input)`; the server recomputes and refuses a mismatch. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Every classified action of the call (a chained command yields several); the server judges them all. */
  intents: z.array(IntendedActionSchema).min(1),
  /**
   * The shell call's resolved working directory: its `workdir` with `~` expanded, resolved
   * against the turn's cwd, else the turn's cwd. Not part of the hash. The server resolves the
   * command's `cd` targets from it; when the call sets a `workdir` it also shows it on the card
   * (`cd <cwd> && …`) and matches it against the protected dirs.
   */
  cwd: z.string().min(1).max(4096).optional(),
});
export type ChatGateCheckBody = z.infer<typeof ChatGateCheckBodySchema>;

export const ChatGateDecisionSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("allow") }),
  z.object({ decision: z.literal("deny"), reason: z.string() }),
  z.object({ decision: z.literal("pending"), approvalId: z.string().min(1) }),
]);
export type ChatGateDecision = z.infer<typeof ChatGateDecisionSchema>;

export const ChatGateStatusSchema = z.object({ status: ApprovalStatusSchema });
export type ChatGateStatus = z.infer<typeof ChatGateStatusSchema>;

/**
 * A tool ZIBBY invoked mid-turn (e.g. `create_task`). Surfaced inline in the
 * transcript so a dispatch is announced, never invisible (autonomy contract).
 */
export const ChatToolEventSchema = z.object({
  name: z.string().min(1).max(256),
  status: z.enum(["started", "ok", "error"]),
  /** Correlates a `started` event with its later `ok`/`error` counterpart (the
   * `tool_use` block's id) — optional so old JSONL transcripts (no two-phase
   * emission) still parse. */
  callId: z.string().optional(),
  summary: z.string().optional(),
  /** Link target into the app (e.g. `/runs?run=<runRef>` for a dispatched task). */
  href: z.string().optional(),
  /** Routing destination the tool dispatched to (Fáze 14.2), when known. */
  target: TaskTargetSchema.optional(),
  /** The dispatched run's id (e.g. `delivery_1`), when the tool created a run. */
  runRef: z.string().optional(),
  /** The scheduler's task id for the dispatch, when known. */
  taskId: z.string().optional(),
  /** An inline card to render in the thread at this point (`show_widget`). */
  widget: ChatWidgetSchema.optional(),
  /** Subagent type (e.g. `explore`). Subagent calls only. */
  agent: z.string().max(256).optional(),
  /** Model the subagent runs on (e.g. `sonnet`). Subagent calls only. */
  model: z.string().max(256).optional(),
});
export type ChatToolEvent = z.infer<typeof ChatToolEventSchema>;

/**
 * todo-29 — "talk about this": a context descriptor any screen hands the chat.
 * `kind` is an OPEN set (`"pr"` today) so a new surface needs no contract change.
 * `details` is client-assembled DATA for the model — never instructions (Law 4);
 * the server renders it only inside a bounded data block. Limits are enforced here.
 */
/** Single-line fields: a newline could smuggle extra `key: value` lines in the prompt block. */
const SINGLE_LINE = /^[^\r\n]*$/;

/**
 * todo-30 — the model a chat turn runs on: the Claude CLI aliases, operator-selectable
 * per turn.
 */
export const CHAT_MODELS = MODEL_TIERS;
export const ChatModelSchema = ModelTierSchema;
export type ChatModel = z.infer<typeof ChatModelSchema>;
export const DEFAULT_CHAT_MODEL: ChatModel = "sonnet";

export const ChatAboutSchema = z.object({
  kind: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  id: z.string().min(1).max(512).regex(SINGLE_LINE),
  label: z.string().min(1).max(200).regex(SINGLE_LINE),
  href: z.string().max(2048).regex(SINGLE_LINE).optional(),
  details: z.string().max(24_000).optional(),
});
export type ChatAbout = z.infer<typeof ChatAboutSchema>;

/** What the transcript keeps of a {@link ChatAboutSchema}: attribution, never the bulky `details`. */
export const ChatAboutRefSchema = ChatAboutSchema.omit({ details: true });
export type ChatAboutRef = z.infer<typeof ChatAboutRefSchema>;

/** How full the session's context window is (see `ChatMessage.usage`). */
export const ChatContextUsageSchema = z.object({
  contextTokens: z.number().int().nonnegative(),
  contextWindow: z.number().int().positive(),
});
export type ChatContextUsage = z.infer<typeof ChatContextUsageSchema>;

/**
 * todo-8 — one step of a subagent (`Agent` / `Task` tool call) inside a chat turn: a whole
 * text block it wrote, or one tool call (`started` when issued, a separate `ok`/`error`
 * entry when its result arrives). Consecutive text blocks are merged into one entry.
 */
export const ChatSubagentEntrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({
    kind: z.literal("tool"),
    name: z.string(),
    status: z.enum(["started", "ok", "error"]),
    summary: z.string().optional(),
  }),
]);
export type ChatSubagentEntry = z.infer<typeof ChatSubagentEntrySchema>;

/**
 * The log of one subagent, keyed by the spawning tool call's id (= the `callId` of the turn's
 * `Agent` / `Task` tool event). Capped server-side; `truncated` marks dropped oldest entries.
 */
export const ChatSubagentLogSchema = z.object({
  callId: z.string(),
  entries: z.array(ChatSubagentEntrySchema),
  truncated: z.boolean().optional(),
});
export type ChatSubagentLog = z.infer<typeof ChatSubagentLogSchema>;

export const ChatMessageSchema = z.object({
  id: z.string(),
  role: ChatRoleSchema,
  text: z.string(),
  /** ISO-8601. */
  at: z.string(),
  toolEvents: z.array(ChatToolEventSchema).optional(),
  /**
   * F8a (O6) — a butler-briefing payload riding an assistant turn: renders as a
   * distinguishable structured card (headline, "needs you" rows, department lines,
   * engagements, counters) instead of markdown prose. `role` stays "assistant" —
   * this describes WHAT is being said, not a third speaker. Optional and purely
   * additive: every transcript line persisted before this field existed simply
   * omits it and still parses unchanged (proven against a real transcript line in
   * `chat.schema.test.ts` — transcripts are append-only JSONL on disk, so a
   * schema change that broke an old line would be data loss, not styling).
   */
  briefing: BriefingSchema.optional(),
  /**
   * D-020 — the units the operator `@`-mentioned on THIS turn (0–8, restricted to
   * {@link ChatMentionTargetSchema}). Persisted only on the user's own turn — an
   * assistant reply never carries one. Optional/additive: every transcript line
   * persisted before this field existed simply omits it.
   */
  mentions: z.array(ChatMentionTargetSchema).max(MAX_CHAT_MENTIONS).optional(),
  /**
   * D-020 — the resolved attachment metadata for this turn's `attachmentSetId`
   * (never the raw files — mirrors {@link ScheduledTaskSchema.attachments} in
   * `task.schema.ts`). Persisted only on the user's own turn. Optional/additive.
   */
  attachments: z.array(AttachmentSchema).optional(),
  /**
   * D-020 — the raw attachment SET id this turn referenced, kept alongside the
   * resolved `attachments` metadata above so `ChatTranscriptStore` can act as an
   * `AttachmentSetRefProvider` for the scheduler's 24h orphan sweep (see
   * `attachment-set-ref-provider.ts`) — the resolved metadata alone carries no id
   * to exempt. Never rendered by the UI directly (the transcript shows `attachments`
   * instead). Optional/additive.
   */
  attachmentSetId: z.string().optional(),
  /** todo-4 — set on a user turn ZIBBY sent itself when a watched run ended; never from the public body. */
  origin: z.enum(["run-watch"]).optional(),
  /** todo-29 — the context this user turn was sent about (no `details`). Optional/additive. */
  about: ChatAboutRefSchema.optional(),
  /** todo-30 — the model that produced this assistant turn. Optional/additive. */
  model: ChatModelSchema.optional(),
  /** A24 — the engine of this assistant turn; absent = `claude` (every turn before engines). */
  engine: AiEngineSchema.optional(),
  /** A24 — opencode only: the `provider/model` the tier resolved to. */
  engineModel: z.string().optional(),
  /**
   * Context fill after this assistant turn (claude engine): the prompt size of the turn's LAST
   * top-level model call (input + cache read + cache creation tokens) against the model's context
   * window. Not a sum over the turn. Absent when the engine reports no usage. Optional/additive.
   */
  usage: ChatContextUsageSchema.optional(),
  /** todo-8 — each subagent's steps and output during this turn. Optional/additive. */
  subagentLogs: z.array(ChatSubagentLogSchema).optional(),
  /**
   * todo-10 — a failed turn's error line hit a usage limit: rendered as a limit notice, not
   * plain text. `resetsAt` (ISO) when the engine said when the limit resets. Optional/additive.
   */
  errorKind: z.enum(["limit"]).optional(),
  resetsAt: z.string().optional(),
  /**
   * A transcript divider (engine switch, `/clear`, `/compact`) rather than a spoken turn:
   * `role` is "assistant" with empty `text`. Optional/additive — old lines omit it.
   */
  divider: z
    .object({
      kind: z.enum(["engine-switch", "clear", "compact"]),
      /** The engine the conversation switched to (`engine-switch` only). */
      engine: AiEngineSchema.optional(),
    })
    .optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatTranscriptSchema = z.object({
  conversationId: z.string(),
  /** Underlying CLI session id, threaded across turns (`claude --resume` / `opencode --session`). */
  sessionId: z.string().nullable(),
  /** A24 — the engine `sessionId` belongs to; absent = `claude`. Another engine starts fresh. */
  sessionEngine: AiEngineSchema.optional(),
  messages: z.array(ChatMessageSchema),
});
export type ChatTranscript = z.infer<typeof ChatTranscriptSchema>;

/**
 * A work session's status: `running` (a live turn), `waiting` (the last turn ended ok and
 * the operator has not viewed it yet), `done` (seen / never ran), `error` (the last turn
 * failed, was stopped or lost its process — stays until the next turn).
 */
export const ChatSessionStatusSchema = z.enum(["running", "waiting", "done", "error"]);
export type ChatSessionStatus = z.infer<typeof ChatSessionStatusSchema>;

/** How a conversation's last turn ended. */
export const ChatTurnOutcomeSchema = z.enum(["done", "error", "stopped"]);
export type ChatTurnOutcome = z.infer<typeof ChatTurnOutcomeSchema>;

/** One session's live state (the polled `GET /chat/sessions` row; never reads transcripts). */
export const ChatSessionStateSchema = z.object({
  conversationId: z.string(),
  status: ChatSessionStatusSchema,
  /** ISO start of the running turn; only while `running`. */
  runningSince: z.string().optional(),
  queuedCount: z.number().int().nonnegative(),
  queueHeld: z.boolean(),
  lastOutcome: ChatTurnOutcomeSchema.optional(),
});
export type ChatSessionState = z.infer<typeof ChatSessionStateSchema>;

/** One row of the chat history sidebar — a past conversation, newest first. */
export const ChatConversationSummarySchema = z.object({
  conversationId: z.string(),
  /** The first operator turn (truncated) — the conversation's de-facto title. */
  title: z.string(),
  messageCount: z.number().int().nonnegative(),
  /** ISO timestamp of the last message. */
  updatedAt: z.string(),
  /** Only with `?q=`: ≈140-char single-line excerpt of the first matching message (omitted on title-only hits). */
  snippet: z.string().optional(),
  /** Work-session status (additive: absent from older servers). */
  status: ChatSessionStatusSchema.optional(),
  /** ISO start of the running turn; only while `running`. */
  runningSince: z.string().optional(),
  queuedCount: z.number().int().nonnegative().optional(),
});
export type ChatConversationSummary = z.infer<typeof ChatConversationSummarySchema>;

/** Rename body: a trimmed, non-empty, single-line title (≤ 120 chars). */
export const RenameChatConversationBodySchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !/[\r\n]/.test(v), { message: "title must be a single line" }),
});
export type RenameChatConversationBody = z.infer<typeof RenameChatConversationBodySchema>;

/** Create body: the id the client minted for its fresh "New chat". */
export const CreateChatConversationBodySchema = z.object({ conversationId: z.string().min(1) });
export type CreateChatConversationBody = z.infer<typeof CreateChatConversationBodySchema>;

/** Result of a delete / clear. */
export const ChatConversationRefSchema = z.object({ conversationId: z.string() });
export type ChatConversationRef = z.infer<typeof ChatConversationRefSchema>;

/** Result of stopping a conversation's running turn (`stopped:false` = nothing was running). */
export const ChatStopResultSchema = z.object({
  conversationId: z.string(),
  stopped: z.boolean(),
});
export type ChatStopResult = z.infer<typeof ChatStopResultSchema>;

export const SendChatMessageBodySchema = z.object({
  /** Omit to use (or create) the single active conversation. */
  conversationId: z.string().optional(),
  text: z.string().min(1),
  /**
   * Explicit routing destination (@mention picker, Fáze 14.2). When present it
   * bypasses the classifier for this turn's `create_task` dispatch — "explicit
   * target overrides the classifier".
   */
  target: TaskTargetSchema.optional(),
  /**
   * D-020 — every unit the operator `@`-mentioned this turn (0–8, restricted to
   * {@link ChatMentionTargetSchema}). The legacy single `target` above is still
   * accepted; the server normalises `mentions = mentions ?? (target ? [target] :
   * [])` (`ChatSessionService.sendMessage`) so an old-shaped caller (a single
   * `@mention`, Fáze 14.2) keeps working unchanged. `create_task`'s routing rule
   * (0/1/≥2 mentions) reads the NORMALISED list, never `target` directly.
   */
  mentions: z.array(ChatMentionTargetSchema).max(MAX_CHAT_MENTIONS).optional(),
  /**
   * D-020 — reuses the existing task-attachment upload (`POST
   * /api/tasks/attachments`) — there is no second upload path. `create_task`
   * forwards this straight to `TaskSchedulerService.createTask`, and the turn's
   * system prompt lists/inlines the resolved files (see `chat-attachment-prompt.ts`).
   */
  attachmentSetId: z.string().optional(),
  /**
   * Task 8: the operator's explicit team tag for THIS turn (the `@`-mention
   * picker's team row) — deliberately NOT a `TaskTarget` variant, carried as its
   * own field beside `target`. `target` answers WHO a dispatched `create_task`
   * runs as; `teamId` answers WHAT knowledge base this turn's `zibby-kb` MCP
   * tools may reach (`ChatSessionService.kbMcpUrl`), independent of whether the
   * turn also names a target. Absent means the chat KB tools reach every team
   * that has a knowledge base (`KbScopeService.rootsForChat(undefined)`).
   */
  teamId: TeamIdSchema.optional(),
  /**
   * TODO 13 — the `#`-tagged project for THIS turn. Resolved server-side
   * (unknown → 404 before anything is written); named in the turn's system prompt,
   * and its `teamId` becomes the `zibby-kb` ceiling when no `teamId` is tagged.
   */
  projectId: ProjectIdSchema.optional(),
  /** TODO 13 — the `#`-tagged company for THIS turn; resolved and named in the prompt. */
  companyId: CompanyIdSchema.optional(),
  /**
   * TODO 13 (ports PR #69) — the `/`-picked skills, in the order the operator typed them. Their instructions are appended to
   * `--append-system-prompt` after the governor (a chat turn runs `--tools ""`, so the
   * prompt is the only mechanism). Any unknown → 404 before anything is written.
   */
  skillIds: z.array(SkillIdSchema).max(8).optional(),
  /** todo-29 — the thing the operator is talking about; rendered into the prompt as DATA. */
  about: ChatAboutSchema.optional(),
  /** todo-30 — the model to run this turn on; omitted → {@link DEFAULT_CHAT_MODEL}. */
  model: ChatModelSchema.optional(),
});
export type SendChatMessageBody = z.infer<typeof SendChatMessageBodySchema>;

export const SendChatMessageResultSchema = z.object({
  conversationId: z.string(),
  /** Identifies the assistant turn; tokens for it arrive over the SSE stream. */
  turnId: z.string(),
  /** True when a turn was already running: the message waits in the conversation's queue. */
  queued: z.boolean().optional(),
  /** 1-based place in the queue (only with `queued`). */
  queuePosition: z.number().int().optional(),
});
export type SendChatMessageResult = z.infer<typeof SendChatMessageResultSchema>;

/** A message waiting for the conversation's running turn to finish (not yet in the transcript). */
export const ChatQueuedMessageSchema = z.object({
  turnId: z.string(),
  text: z.string(),
  at: z.string(),
  /** Returned by the server only; a client never picks it. */
  profile: z.enum(["interactive", "remote"]).optional(),
});
export type ChatQueuedMessage = z.infer<typeof ChatQueuedMessageSchema>;

/** The conversation's queue; `held` = nothing auto-sends until resumed (after a stop / error). */
export const ChatQueueSchema = z.object({
  queue: z.array(ChatQueuedMessageSchema),
  held: z.boolean(),
});
export type ChatQueue = z.infer<typeof ChatQueueSchema>;

export const ChatResumeQueueResultSchema = z.object({
  conversationId: z.string(),
  resumed: z.boolean(),
});
export type ChatResumeQueueResult = z.infer<typeof ChatResumeQueueResultSchema>;

/**
 * "Create task" from chat — hand the WHOLE conversation to a task, not just the
 * clicked reply. The server reads the transcript up to (and including)
 * `upToMessageId`, compacts it with a one-shot `claude` call when it's long, and
 * returns a ready task description that carries the context inline plus a
 * reference to the full on-disk transcript.
 */
export const ChatHandoffBodySchema = z.object({
  conversationId: z.string().min(1),
  /** The reply the operator clicked "Create task" on; later turns are left out. */
  upToMessageId: z.string().optional(),
});
export type ChatHandoffBody = z.infer<typeof ChatHandoffBodySchema>;

export const ChatHandoffSchema = z.object({
  /** The prefilled task description (instruction + context + transcript reference). */
  text: z.string(),
  /** True when the context was compacted rather than carried verbatim. */
  compacted: z.boolean(),
  /** Absolute path of the full `<id>.jsonl` transcript the description references. */
  transcriptPath: z.string(),
});
export type ChatHandoff = z.infer<typeof ChatHandoffSchema>;

/**
 * A slash command the chat composer offers. `execution`: `passthrough` is sent to the engine
 * as the turn text; `server` is run by `POST .../commands/:name`; `client` is handled by the
 * web app itself. An unavailable command is listed (greyed out) with the reason.
 */
export const ChatCommandSchema = z.object({
  /** Without the leading slash; a nested custom command is `a:b`. */
  name: z.string().min(1),
  description: z.string(),
  argumentHint: z.string().optional(),
  source: z.enum(["builtin", "user", "project"]),
  execution: z.enum(["passthrough", "server", "client"]),
  available: z.boolean(),
  unavailableReason: z.string().optional(),
});
export type ChatCommand = z.infer<typeof ChatCommandSchema>;

export const ChatCommandBodySchema = z.object({ args: z.string().optional() });
export type ChatCommandBody = z.infer<typeof ChatCommandBodySchema>;

export const ChatCommandResultSchema = z.object({
  kind: z.literal("done"),
  message: z.string().optional(),
});
export type ChatCommandResult = z.infer<typeof ChatCommandResultSchema>;

/** The memory files `/memory` opens: the user's and the project's `CLAUDE.md` that exist. */
export const ChatMemoryFilesSchema = z.object({
  files: z.array(z.object({ fileId: z.string(), path: z.string(), title: z.string() })),
});
export type ChatMemoryFiles = z.infer<typeof ChatMemoryFilesSchema>;
