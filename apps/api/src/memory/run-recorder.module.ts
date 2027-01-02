import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module";
import { WorkflowsModule } from "../workflows/workflows.module";
import { ProjectsModule } from "../projects/projects.module";
import { BlackboardModule } from "../blackboard/blackboard.module";
import { MemoryModule } from "./memory.module";
import { ScheduledTasksStorageModule } from "../tasks/scheduled-tasks-storage.module";
import { RUN_PROJECT_RESOLVER } from "./recall.helper";
import { RunRecorderService } from "./run-recorder.service";

/**
 * The run recorder (Phase 4): writes a durable trace of every finished run into
 * the vault. It consumes the runners (Agents/Workflows) AND the vault (Memory), so
 * it must sit a level ABOVE all three — Agents/Workflows already import Memory for
 * grounding, so a recorder inside MemoryModule would close a Nest DI cycle. This
 * is the exact shape TasksModule uses for outcome write-back.
 */
@Module({
  imports: [
    BlackboardModule,
    MemoryModule,
    AgentsModule,
    WorkflowsModule,
    ProjectsModule,
    ScheduledTasksStorageModule,
  ],
  providers: [
    RunRecorderService,
    { provide: RUN_PROJECT_RESOLVER, useExisting: RunRecorderService },
  ],
})
export class RunRecorderModule {}
