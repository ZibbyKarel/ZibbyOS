import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { Goal, GoalInstance, GoalStep, RoadmapItem } from "@zibby/contracts";
import { RoadmapStore } from "../roadmap/roadmap.store";
import { withPathLock } from "../shared/file-storage";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";

/** `RoadmapItemIdSchema`'s and `name`'s caps. */
const ID_MAX = 200;
const NAME_MAX = 512;

export function goalEpicItemId(goalId: string): string {
  return `goal-${goalId}`;
}

/** Deterministic roadmap id of a step; a hash suffix keeps two step ids with one slug apart. */
export function goalStepItemId(goalId: string, stepId: string): string {
  const prefix = `${goalEpicItemId(goalId)}-`;
  const slug =
    stepId
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^[-._]+|[-._]+$/g, "") || "step";
  if (slug === stepId && prefix.length + slug.length <= ID_MAX) return `${prefix}${slug}`;
  const hash = createHash("sha1").update(stepId).digest("hex").slice(0, 8);
  return `${prefix}${slug.slice(0, ID_MAX - prefix.length - hash.length - 1)}-${hash}`;
}

type Mirrored = Pick<RoadmapItem, "id" | "level" | "name" | "dependsOn" | "lifecycle" | "runs"> &
  Partial<Pick<RoadmapItem, "parentId" | "resolution">> & { description?: string };

const LIFECYCLE: Record<GoalStep["status"], RoadmapItem["lifecycle"]> = {
  pending: "todo",
  blocked: "todo",
  running: "running",
  done: "done",
  failed: "failed",
  skipped: "archived",
};

/** The step's task as a run on the item: appended once, then its outcome follows the step. */
function mirrorRuns(step: GoalStep, runs: RoadmapItem["runs"], now: string): RoadmapItem["runs"] {
  const outcome =
    step.status === "running" || step.status === "done" || step.status === "failed"
      ? step.status
      : undefined;
  if (!step.taskId || !outcome) return runs;
  const finished = outcome === "running" ? {} : { finishedAt: now };
  const known = runs.find((r) => r.taskId === step.taskId);
  if (!known) return [...runs, { taskId: step.taskId, startedAt: now, ...finished, outcome }];
  if (known.outcome === outcome) return runs;
  return runs.map((r) =>
    r === known ? { taskId: r.taskId, startedAt: r.startedAt, ...finished, outcome } : r,
  );
}

/** `next` over `current`, or `null` when nothing but `updatedAt` would change. */
function merge(
  current: RoadmapItem | undefined,
  next: Mirrored,
  base: Pick<RoadmapItem, "projectId" | "goalId">,
  now: string,
): RoadmapItem | null {
  const item: RoadmapItem = {
    ...(current ?? {
      source: { kind: "manual" },
      attachments: [],
      dependsOnFromSource: [],
      syncNotes: [],
      createdAt: now,
      updatedAt: now,
    }),
    ...base,
    ...next,
    description: next.description ?? "",
    parentId: next.parentId,
    resolution: next.resolution,
  };
  if (current && JSON.stringify(sorted(current)) === JSON.stringify(sorted(item))) return null;
  return { ...item, updatedAt: now };
}

/** Key-order and `undefined` independent form, for the change check. */
function sorted(item: RoadmapItem): [string, unknown][] {
  return Object.entries(item)
    .filter(([key, value]) => value !== undefined && key !== "updatedAt")
    .sort(([a], [b]) => a.localeCompare(b));
}

/**
 * The roadmap items one instance's steps should be: an epic for the goal and a task per step.
 * Returns only the items to write (new or changed). A step that left the plan is archived as
 * `wont-do`, never deleted; a finished one stays `done` (a new cycle replaces the step list).
 */
export function mirrorGoalSteps(input: {
  goal: Pick<Goal, "id" | "name">;
  projectId: string;
  steps: readonly GoalStep[];
  /** The instance reached its outcome: the epic is done. */
  instanceDone?: boolean;
  existing: readonly RoadmapItem[];
  now: string;
}): RoadmapItem[] {
  const { goal, projectId, steps, existing, now } = input;
  const base = { projectId, goalId: goal.id };
  const mine = new Map(existing.filter((i) => i.goalId === goal.id).map((i) => [i.id, i]));
  const epicId = goalEpicItemId(goal.id);
  const known = new Set(steps.map((s) => s.id));

  const wanted: Mirrored[] = [
    {
      id: epicId,
      level: "epic",
      name: goal.name.slice(0, NAME_MAX),
      dependsOn: [],
      lifecycle: input.instanceDone ? "done" : "todo",
      runs: [],
    },
    ...steps.map((step): Mirrored => {
      const id = goalStepItemId(goal.id, step.id);
      return {
        id,
        level: "task",
        parentId: epicId,
        name: step.title.slice(0, NAME_MAX),
        description: step.note,
        dependsOn: (step.dependsOn ?? [])
          .filter((dep) => known.has(dep))
          .map((dep) => goalStepItemId(goal.id, dep)),
        lifecycle: LIFECYCLE[step.status],
        ...(step.status === "skipped" ? { resolution: "wont-do" as const } : {}),
        runs: mirrorRuns(step, mine.get(id)?.runs ?? [], now),
      };
    }),
  ];
  const wantedIds = new Set(wanted.map((w) => w.id));

  const changed = wanted.flatMap((w) => merge(mine.get(w.id), w, base, now) ?? []);
  const dropped = [...mine.values()]
    .filter((i) => !wantedIds.has(i.id) && i.lifecycle !== "done" && i.lifecycle !== "archived")
    .map(
      (i): RoadmapItem => ({
        ...i,
        lifecycle: "archived",
        resolution: "wont-do",
        updatedAt: now,
      }),
    );
  return [...changed, ...dropped];
}

/** Writes a project-bound goal instance's steps to the roadmap (`docs/api/goals.md`). */
@Injectable()
export class GoalRoadmapMirrorService {
  private readonly log: ScopedLogger;

  constructor(
    private readonly roadmap: RoadmapStore,
    logger: LoggerService,
  ) {
    this.log = logger.child(GoalRoadmapMirrorService.name);
  }

  /** Never throws: the mirror is a view, a failure must not cost the goal its tick. */
  async sync(goal: Goal, instanceKey: string, instance: GoalInstance | undefined): Promise<void> {
    // `_` has no project. No `steps` = none planned (yet, after a cycle rollover): keep the items.
    const steps = instance?.steps;
    if (instanceKey === "_" || !instance || !steps) return;
    try {
      await withPathLock(`goal-roadmap-mirror:${goal.id}:${instanceKey}`, async () => {
        const existing = await this.roadmap.list(instanceKey);
        if (steps.length === 0 && !existing.some((i) => i.goalId === goal.id)) return;
        const before = new Set(existing.map((i) => i.id));
        const items = mirrorGoalSteps({
          goal,
          projectId: instanceKey,
          steps,
          instanceDone: instance.status === "done",
          existing,
          now: new Date().toISOString(),
        });
        for (const item of items) {
          if (before.has(item.id)) {
            await this.roadmap.update(instanceKey, item.id, () => item);
          } else await this.roadmap.put(item);
        }
      });
    } catch (error) {
      this.log.warn("goal steps could not be written to the roadmap", {
        goalId: goal.id,
        instance: instanceKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
