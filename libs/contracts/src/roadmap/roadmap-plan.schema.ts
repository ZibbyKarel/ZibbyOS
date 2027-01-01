import { z } from "zod";
import { IsoDateTimeSchema } from "../common.schema";
import { ProjectIdSchema } from "../projects/project.schema";
import { RoadmapItemIdSchema } from "./roadmap-item.schema";

/** Caps that keep one plan reviewable behind a single approval. */
export const ROADMAP_PLAN_MAX_EPICS = 8;
export const ROADMAP_PLAN_MAX_TASKS_PER_EPIC = 15;
export const ROADMAP_PLAN_MAX_TASKS = 60;

/** A plan-local name of an epic or task; `dependsOn` refers to task keys. */
const PlanKeySchema = z.string().regex(/^[a-z0-9-]{1,32}$/);

export const RoadmapPlanTaskSchema = z.object({
  key: PlanKeySchema,
  name: z.string().min(1).max(200),
  description: z.string().max(4000).default(""),
  dependsOn: z.array(PlanKeySchema).max(ROADMAP_PLAN_MAX_TASKS_PER_EPIC).default([]),
});

export const RoadmapPlanEpicSchema = z.object({
  key: PlanKeySchema,
  projectId: ProjectIdSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(4000).default(""),
  tasks: z.array(RoadmapPlanTaskSchema).min(1).max(ROADMAP_PLAN_MAX_TASKS_PER_EPIC),
});

const PlanFields = z.object({
  /** The direction the operator gave, in their words. */
  direction: z.string().trim().min(1).max(2000),
  epics: z.array(RoadmapPlanEpicSchema).min(1).max(ROADMAP_PLAN_MAX_EPICS),
});

const withinTaskCap = (plan: z.infer<typeof PlanFields>) =>
  plan.epics.reduce((n, epic) => n + epic.tasks.length, 0) <= ROADMAP_PLAN_MAX_TASKS;

export const RoadmapPlanInputSchema = PlanFields.refine(withinTaskCap, {
  message: `a plan has at most ${ROADMAP_PLAN_MAX_TASKS} tasks in total`,
  path: ["epics"],
});
export type RoadmapPlanInput = z.infer<typeof RoadmapPlanInputSchema>;

/**
 * A multi-project plan for a direction, stored until the operator decides its one
 * `roadmap-plan` approval (whose `runId` is this plan's id).
 */
export const RoadmapPlanSchema = PlanFields.extend({
  id: z.string().min(1),
  status: z.enum(["pending", "applied", "rejected", "failed"]),
  approvalId: z.string().optional(),
  /** projectId → the ids of the epics and tasks created there. */
  createdItemIds: z.record(z.string(), z.array(RoadmapItemIdSchema)).optional(),
  error: z.string().optional(),
  requestedBy: z.string().optional(),
  createdAt: IsoDateTimeSchema,
  decidedAt: IsoDateTimeSchema.optional(),
});
export type RoadmapPlan = z.infer<typeof RoadmapPlanSchema>;
