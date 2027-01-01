import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { ApprovalsModule } from "../approvals/approvals.module";
import { BudgetModule } from "../budget/budget.module";
import { RunSlotsModule } from "../run-slots/run-slots.module";
import { GatesModule } from "../gates/gates.module";
import { LoopsModule } from "../loops/loops.module";
import { LimitsModule } from "../limits/limits.module";
import { McpModule } from "../mcp/mcp.module";
import { MemoryModule } from "../memory/memory.module";
import { WorkflowsModule } from "../workflows/workflows.module";
import { ProjectsModule } from "../projects/projects.module";
import { ResolvedProjectModule } from "../projects/resolved-project.module";
import { TodoModule } from "../todo/todo.module";
import { WorkspaceModule } from "../workspace/workspace.module";
import { AttachmentStorageService } from "./attachment-storage.service";
import { ClaudeCliRouter } from "./claude-cli-router";
import { ClaudeCliTaskNamer } from "./claude-cli-task-namer";
import { KeywordScorer } from "./keyword-scorer";
import { ScheduledTasksStorageModule } from "./scheduled-tasks-storage.module";
import { TaskClassifierService } from "./task-classifier.service";
import { TaskOutputService } from "./task-output.service";
import { TaskParentsService } from "./task-parents.service";
import { TASK_ROUTER } from "./task-router";
import { TaskRunLogsController } from "./task-run-logs.controller";
import { TaskRunsController } from "./task-runs.controller";
import { StuckRunWatcherService } from "./stuck-run-watcher.service";
import { TaskRunsService } from "./task-runs.service";
import { TaskSchedulerService } from "./task-scheduler.service";
import { TasksController } from "./tasks.controller";

/**
 * Task routing + the deferred-task scheduler. Reuses the agents and workflows
 * stores (imported for their catalog) and their runner services (to dispatch a
 * task — immediately or when a scheduled one comes due). ProjectsModule + BudgetModule
 * back Phase 8's project attribution and the budget/concurrency guard; the
 * scheduled-tasks store is its own module so BudgetModule can share it cycle-free.
 * The primary router is the `claude -p` AI categorizer; the keyword scorer is the
 * always-available fallback. Concurrency is decided by run slots (RunSlotsModule):
 * the global `maxConcurrentRuns` plus the project's optional `budget.maxConcurrent`.
 */
import { MachineConfigModule } from "../machine/machine-config.module";

@Module({
  imports: [
    AgentsModule,
    RunSlotsModule,
    WorkflowsModule,
    LoopsModule,
    ProjectsModule,
    ResolvedProjectModule,
    BudgetModule,
    ApprovalsModule,
    GatesModule,
    LimitsModule,
    WorkspaceModule,
    TodoModule,
    MachineConfigModule,
    McpModule,
    MemoryModule,
    ScheduledTasksStorageModule,
  ],
  // Order matters: Nest registers controllers in this order and Express matches
  // the first route that fits. `TasksController` owns `GET /api/tasks/:id`
  // (ZB-04a), which would swallow `GET /api/tasks/runs` (id = "runs") if it were
  // registered first — so the literal `/api/tasks/runs*` controllers go first.
  controllers: [TaskRunsController, TaskRunLogsController, TasksController],
  providers: [
    TaskSchedulerService,
    TaskRunsService,
    StuckRunWatcherService,
    TaskParentsService,
    TaskClassifierService,
    TaskOutputService,
    AttachmentStorageService,
    ClaudeCliTaskNamer,
    KeywordScorer,
    { provide: TASK_ROUTER, useClass: ClaudeCliRouter },
  ],
  // Re-export the storage module + scheduler so the channel triage flow (Phase 5.3)
  // can dispatch a task and read its outcome back onto the channel item.
  // TaskRunsService is also exported (Phase 82) so `DepartmentsModule` can read the
  // unified run feed for its status aggregation without re-implementing the merge.
  // TaskParentsService (ZB-04a) is exported the same way, so `DepartmentsController`
  // can serve `GET /api/departments/:id/subtasks` off the one read model instead of
  // duplicating the parent/subtask derivation.
  exports: [
    TaskSchedulerService,
    TaskRunsService,
    TaskParentsService,
    // Exported so `RoadmapGateService` can ask the ONE question the switchboard
    // should ask for a gate release — "whose domain is this?" — via
    // `classifyDepartment`, and let the department pick its own unit.
    TaskClassifierService,
    AttachmentStorageService,
    ScheduledTasksStorageModule,
  ],
})
export class TasksModule {}
