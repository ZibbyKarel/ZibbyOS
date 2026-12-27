import { Injectable } from "@nestjs/common";
import {
  type Project,
  type RoadmapBoardCard,
  type RoadmapItem,
  type TaskRun,
  type Workflow,
  isCleared,
} from "@zibby/contracts";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { TaskRunsService } from "../tasks/task-runs.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { boardColumn } from "./board-column";
import { phaseRole } from "./phase-role";
import { RoadmapGateService } from "./roadmap-gate.service";
import { RoadmapStore } from "./roadmap.store";

const DONE_DAYS = 30;
const DONE_LIMIT = 50;
const CARD_PREVIEW = 300;

/** Lifecycles that mean ZIBBY is (or was) on a tracker copy that has no run record. */
const ZIBBY_LIFECYCLES: ReadonlySet<RoadmapItem["lifecycle"]> = new Set([
  "enqueued",
  "running",
  "awaiting-merge",
  "failed",
]);

/** Untouched tracker copies stay in the Inbox, epics on their project's roadmap. */
const onBoard = (item: RoadmapItem) =>
  item.level === "task" &&
  (item.source.kind === "manual" ||
    item.runs.length > 0 ||
    ZIBBY_LIFECYCLES.has(item.lifecycle) ||
    item.resolution !== undefined);

/**
 * The cross-project board: every ticket with its derived column. Read-only, one pass over
 * the stores per request; nothing about a column is ever written down.
 */
@Injectable()
export class RoadmapBoardService {
  private readonly log: ScopedLogger;

  constructor(
    private readonly roadmap: RoadmapStore,
    private readonly projects: ProjectsStorageService,
    private readonly taskRuns: TaskRunsService,
    private readonly workflows: WorkflowsStorageService,
    private readonly gate: RoadmapGateService,
    logger: LoggerService,
  ) {
    this.log = logger.child(RoadmapBoardService.name);
  }

  async list(): Promise<RoadmapBoardCard[]> {
    const [projectIds, projects, runs, workflows] = await Promise.all([
      this.roadmap.projectIds(),
      this.projects.list(),
      this.taskRuns.listTaskRuns().catch((error: unknown): TaskRun[] => {
        this.warn("board: runs unreadable, columns derived without them", error);
        return [];
      }),
      this.workflows.list(),
    ]);
    // `listTaskRuns` is newest first, so the first run seen for a task wins.
    const runByTask = new Map<string, TaskRun>();
    for (const run of runs) {
      const taskId = run.taskId ?? run.runId;
      if (!runByTask.has(taskId)) runByTask.set(taskId, run);
    }
    const workflowById = new Map(workflows.map((w) => [w.id, w]));
    const projectById = new Map(projects.map((p) => [p.id, p]));

    const perProject = await Promise.all(
      projectIds.map(async (projectId) => {
        const project = projectById.get(projectId);
        if (!project) return [];
        try {
          return await this.cardsFor(project, runByTask, workflowById);
        } catch (error) {
          this.warn(`board: project "${projectId}" skipped`, error);
          return [];
        }
      }),
    );
    return trimDone(perProject.flat());
  }

  private async cardsFor(
    project: Project,
    runByTask: ReadonlyMap<string, TaskRun>,
    workflowById: ReadonlyMap<string, Workflow>,
  ): Promise<RoadmapBoardCard[]> {
    const items = await this.roadmap.list(project.id);
    const byId = new Map(items.map((i) => [i.id, i]));
    const get = (id: string) => byId.get(id);
    const parked = items.some((i) => i.lifecycle === "enqueued")
      ? await this.gate.pendingRoutingItemIds(project.id)
      : new Set<string>();

    return items.filter(onBoard).flatMap((item) => {
      const taskId = item.runs[item.runs.length - 1]?.taskId;
      const run = taskId ? runByTask.get(taskId) : undefined;
      // A sub-workflow or parallel branches have no single phase to take a role from.
      const waiting = run?.pendingChild || run?.pendingBranches;
      const phase = waiting
        ? undefined
        : workflowById.get(run?.owner ?? "")?.phases.find((p) => p.id === run?.currentStage);
      const placed = boardColumn({
        item,
        runStatus: run?.status,
        role: phaseRole(phase),
        routingPending: parked.has(item.id),
      });
      if (!placed) return [];
      const epic = item.parentId ? get(item.parentId) : undefined;
      return [
        {
          ...item,
          // A card shows a preview and resumes the last run; the ticket page reads the rest.
          description: item.description.slice(0, CARD_PREVIEW),
          runs: item.runs.slice(-1),
          ...placed,
          project: { id: project.id, name: project.name },
          blockedBy: item.overrideBlocked
            ? []
            : item.dependsOn.flatMap((id) => {
                const dep = get(id);
                return dep && !isCleared(id, get)
                  ? [{ id, name: dep.name, lifecycle: dep.lifecycle }]
                  : [];
              }),
          ...(epic?.level === "epic" ? { epic: { id: epic.id, name: epic.name } } : {}),
          ...(run
            ? {
                run: {
                  runId: run.runId,
                  status: run.status,
                  ...(run.currentStage ? { phaseId: run.currentStage } : {}),
                },
              }
            : {}),
        },
      ];
    });
  }

  private warn(message: string, error: unknown): void {
    this.log.warn(message, { error: error instanceof Error ? error.message : String(error) });
  }
}

/** The done column holds the last {@link DONE_DAYS} days, at most {@link DONE_LIMIT}, newest first. */
function trimDone(cards: RoadmapBoardCard[]): RoadmapBoardCard[] {
  const since = new Date(Date.now() - DONE_DAYS * 86_400_000).toISOString();
  const done = cards
    .filter((c) => c.column === "done" && c.updatedAt >= since)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, DONE_LIMIT);
  return [...cards.filter((c) => c.column !== "done"), ...done];
}
