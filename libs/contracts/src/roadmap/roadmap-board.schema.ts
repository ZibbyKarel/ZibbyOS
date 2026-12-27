import { z } from "zod";
import { ProjectIdSchema } from "../projects/project.schema";
import { TaskRunStatusSchema } from "../tasks/task-run.schema";
import { RoadmapItemSchema } from "./roadmap-item.schema";

/** The board's columns, in flow order. Derived by the API per request: never stored. */
export const BoardColumnSchema = z.enum([
  "todo",
  "in-progress",
  "review",
  "testing",
  "awaiting-merge",
  "needs-you",
  "done",
]);
export type BoardColumn = z.infer<typeof BoardColumnSchema>;

/** Why a card waits for the operator. */
export const NeedsYouSchema = z.enum(["triage", "close-request", "failed", "routing", "run"]);
export type NeedsYou = z.infer<typeof NeedsYouSchema>;

export const RoadmapBoardCardSchema = RoadmapItemSchema.extend({
  project: z.object({ id: ProjectIdSchema, name: z.string() }),
  column: BoardColumnSchema,
  needsYou: NeedsYouSchema.optional(),
  /** Only the blockers that still block. */
  blockedBy: z.array(RoadmapItemSchema.pick({ id: true, name: true, lifecycle: true })),
  epic: RoadmapItemSchema.pick({ id: true, name: true }).optional(),
  /** The run behind the item's last release, when the feed still has it. */
  run: z
    .object({
      runId: z.string(),
      status: TaskRunStatusSchema,
      phaseId: z.string().optional(),
    })
    .optional(),
});
export type RoadmapBoardCard = z.infer<typeof RoadmapBoardCardSchema>;

export const RoadmapBoardResponseSchema = z.object({ cards: z.array(RoadmapBoardCardSchema) });
export type RoadmapBoardResponse = z.infer<typeof RoadmapBoardResponseSchema>;
