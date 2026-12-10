import { z } from "zod";

/** `prevHash` of the first receipt ever written. */
export const RECEIPT_GENESIS_HASH = "0".repeat(64);

/**
 * Where a receipt sits in an action's life: `intent` is written BEFORE the action (no
 * receipt, no action), then exactly one of `done` / `failed`. `refused` stands alone: the
 * broker did not let the action start (ZIBBY is paused).
 */
export const ReceiptPhaseSchema = z.enum(["intent", "done", "failed", "refused"]);
export type ReceiptPhase = z.infer<typeof ReceiptPhaseSchema>;

/** Who acted: ZIBBY on its own, or the operator in person through ZIBBY. */
export const ReceiptActorSchema = z.enum(["zibby", "operator"]);
export type ReceiptActor = z.infer<typeof ReceiptActorSchema>;

/** What the action came from, as far as the caller knows it. */
export const ReceiptOriginSchema = z
  .object({
    taskId: z.string().optional(),
    runId: z.string().optional(),
    goalId: z.string().optional(),
    projectId: z.string().optional(),
    itemId: z.string().optional(),
  })
  .strict();
export type ReceiptOrigin = z.infer<typeof ReceiptOriginSchema>;

/**
 * One immutable record of an action with an outside effect (North Star: Receipt). Receipts
 * form one hash chain: `hash` = sha256 of `prevHash`, a newline and the JSON of the receipt
 * without `hash`, in file order, so a rewritten or removed receipt breaks every later one.
 */
export const ReceiptSchema = z.object({
  id: z.string(),
  /** Position in the chain, from 1, without gaps. */
  seq: z.number().int().positive(),
  at: z.string(),
  /** Joins an action's `intent` receipt with its `done` / `failed` one. */
  actionId: z.string(),
  phase: ReceiptPhaseSchema,
  /** The kind of action, e.g. `git.push`, `pr.open`, `pr.merge`, `message.send`. */
  verb: z.string().min(1),
  /** What it acts on, e.g. `owner/repo#12`, `origin feat/x`, a channel. */
  target: z.string(),
  summary: z.string(),
  actor: ReceiptActorSchema,
  origin: ReceiptOriginSchema.optional(),
  /** The mandate the action ran under (a goal id, an Autopilot place), when known. */
  mandate: z.string().optional(),
  /** `failed` / `refused` only: why. */
  error: z.string().optional(),
  /** How to take the action back, as a recipe for the operator. Never executed by ZIBBY. */
  undo: z.string().optional(),
  prevHash: z.string(),
  hash: z.string(),
});
export type Receipt = z.infer<typeof ReceiptSchema>;

export const ReceiptListSchema = z.object({ receipts: z.array(ReceiptSchema) });
export type ReceiptList = z.infer<typeof ReceiptListSchema>;

export const ReceiptListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/** Result of walking the whole chain. */
export const ReceiptVerificationSchema = z.object({
  ok: z.boolean(),
  /** Valid receipts walked. */
  count: z.number().int().nonnegative(),
  /** Lines that are not receipts (a torn write); they never hide a missing receipt. */
  garbageLines: z.number().int().nonnegative(),
  /** The first break, when `ok` is false. */
  brokenAt: z.object({ file: z.string(), line: z.number().int(), reason: z.string() }).optional(),
});
export type ReceiptVerification = z.infer<typeof ReceiptVerificationSchema>;
