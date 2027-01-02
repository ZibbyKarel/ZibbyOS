import { Module } from "@nestjs/common";
import { AgentRunnerService, RUNS_DIR } from "./agent-runner.service";
import { AgentRunsController } from "./agent-runs.controller";
import { ApprovalsModule } from "../approvals/approvals.module";
import { GatesController } from "../gates/gates.controller";
import { GatesModule } from "../gates/gates.module";
import { LimitsModule } from "../limits/limits.module";
import { MemoryModule } from "../memory/memory.module";
import { SkillsModule } from "../skills/skills.module";
import { ProjectsModule } from "../projects/projects.module";
import { ClaudeRunModule } from "../runner/claude-run.module";
import { WorkspaceModule } from "../workspace/workspace.module";
import { dataDir, recipesDir } from "../shared/data-dir";
import { AgentsController } from "./agents.controller";
import { AGENTS_DIR, AgentsStorageService } from "./agents.storage.service";
import { CategoriesController } from "./categories.controller";
import { CategoriesStorageService } from "./categories.storage.service";

/** Agent definitions: `<recipes>/agents`. */
export function resolveAgentsDir(): string {
  return recipesDir("agents");
}

/** Run artifacts (logs + per-run sandboxes): `<data>/agents/runs`. */
export function resolveRunsDir(): string {
  return dataDir("agents", "runs");
}

@Module({
  imports: [
    ApprovalsModule,
    GatesModule,
    ClaudeRunModule,
    LimitsModule,
    MemoryModule,
    ProjectsModule,
    SkillsModule,
    WorkspaceModule,
  ],
  // CategoriesController, AgentRunsController and GatesController are declared
  // before AgentsController so their static / more-specific routes
  // (`GET /agents/categories`, `GET /agents/running`, `GET /agents/:id/gates`) are
  // registered ahead of the agents resource's `GET /agents/:id`.
  controllers: [CategoriesController, AgentRunsController, GatesController, AgentsController],
  providers: [
    { provide: AGENTS_DIR, useFactory: resolveAgentsDir },
    { provide: RUNS_DIR, useFactory: resolveRunsDir },
    AgentsStorageService,
    CategoriesStorageService,
    AgentRunnerService,
  ],
  exports: [AgentsStorageService, CategoriesStorageService, AgentRunnerService],
})
export class AgentsModule {}
