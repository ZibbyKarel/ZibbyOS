import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";

/** Record kinds of the agent blackboard. `answer` is a reply, `insight` is made by reflection. */
export const BlackboardRecordTypeSchema = z.enum([
  "working",
  "need",
  "finding",
  "question",
  "answer",
  "insight",
]);
export type BlackboardRecordType = z.infer<typeof BlackboardRecordTypeSchema>;

export const BlackboardStatusSchema = z.enum([
  "open",
  "answered",
  "resolved",
  "expired",
  "promoted",
]);
export type BlackboardStatus = z.infer<typeof BlackboardStatusSchema>;

export const BlackboardDomainSchema = z.enum(["work", "personal"]);
export type BlackboardDomain = z.infer<typeof BlackboardDomainSchema>;

export const BLACKBOARD_TITLE_MIN = 3;
export const BLACKBOARD_TITLE_MAX = 120;
export const BLACKBOARD_BODY_MAX = 600;

/** Set by the server from the verified run; never sent by an agent. */
export const BlackboardAuthorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("agent"),
    /** Workflow run id, or the agent run id without the process suffix (`<agentId>_<startedMs>`). */
    runId: z.string(),
    phaseId: z.string().optional(),
    agentId: z.string(),
    taskId: z.string().optional(),
  }),
  z.object({ kind: z.literal("operator") }),
  z.object({ kind: z.literal("system") }),
]);
export type BlackboardAuthor = z.infer<typeof BlackboardAuthorSchema>;

export const BlackboardRecordSchema = z.object({
  id: z.string(),
  type: BlackboardRecordTypeSchema,
  title: z.string().min(BLACKBOARD_TITLE_MIN).max(BLACKBOARD_TITLE_MAX),
  body: z.string().max(BLACKBOARD_BODY_MAX),
  /** Root of the thread (the record's own id when it is the root). */
  threadId: z.string(),
  replyTo: z.string().optional(),
  projectId: z.string().optional(),
  domain: BlackboardDomainSchema,
  author: BlackboardAuthorSchema,
  status: BlackboardStatusSchema,
  createdAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  /** Insight only: the records it was made from. */
  sources: z.array(z.string()).optional(),
});
export type BlackboardRecord = z.infer<typeof BlackboardRecordSchema>;

/** A record as the API returns it, with what the log knows about it. */
export const BlackboardRecordViewSchema = BlackboardRecordSchema.extend({
  /** Answers in the thread rooted at this record. */
  replies: z.number().int().min(0),
  /** Distinct runs other than the author that were given the text. */
  readers: z.number().int().min(0),
  /** The operator asked to save it to the brain; the nightly reflection does it. */
  pinned: z.boolean(),
});
export type BlackboardRecordView = z.infer<typeof BlackboardRecordViewSchema>;

export const BlackboardReadViaSchema = z.enum(["board_read", "recall_memory", "notice", "wait"]);
export type BlackboardReadVia = z.infer<typeof BlackboardReadViaSchema>;

export const BlackboardReadSchema = z.object({
  recordId: z.string(),
  runId: z.string(),
  phaseId: z.string().optional(),
  agentId: z.string().optional(),
  via: BlackboardReadViaSchema,
  at: IsoDateTimeSchema,
});
export type BlackboardRead = z.infer<typeof BlackboardReadSchema>;

export const BlackboardListQuerySchema = z.object({
  projectId: z.string().optional(),
  domain: BlackboardDomainSchema.optional(),
  type: BlackboardRecordTypeSchema.optional(),
  status: BlackboardStatusSchema.optional(),
  /** Only records created at or after this time. */
  since: IsoDateTimeSchema.optional(),
});
export type BlackboardListQuery = z.infer<typeof BlackboardListQuerySchema>;

/** Counted over the project / domain / since filter, before the type and status filter. */
export const BlackboardCountsSchema = z.object({
  total: z.number().int(),
  /** Open `question` and `need` records: the number on the tab. */
  openAsks: z.number().int(),
  byType: z.object({
    working: z.number().int(),
    need: z.number().int(),
    finding: z.number().int(),
    question: z.number().int(),
    answer: z.number().int(),
    insight: z.number().int(),
  }),
});
export type BlackboardCounts = z.infer<typeof BlackboardCountsSchema>;

export const BlackboardRecordListSchema = z.object({
  /** Newest first. */
  records: z.array(BlackboardRecordViewSchema),
  counts: BlackboardCountsSchema,
});
export type BlackboardRecordList = z.infer<typeof BlackboardRecordListSchema>;

export const BlackboardThreadSchema = z.object({
  root: BlackboardRecordViewSchema,
  /** Oldest first. */
  replies: z.array(BlackboardRecordViewSchema),
  /** Who was given the root or a reply. */
  reads: z.array(BlackboardReadSchema),
});
export type BlackboardThread = z.infer<typeof BlackboardThreadSchema>;

export const BlackboardReplyBodySchema = z
  .object({ body: z.string().trim().min(1).max(BLACKBOARD_BODY_MAX) })
  .strict();
export type BlackboardReplyBody = z.infer<typeof BlackboardReplyBodySchema>;
