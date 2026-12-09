import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { ProjectsModule } from "../projects/projects.module";
import { dataDir } from "../shared/data-dir";
import { GoalDirectorStore } from "./goal-director.store";
import { GoalStateStore } from "./goal-state.store";
import { GoalsController } from "./goals.controller";
import { GOALS_DIR, GoalsStorageService } from "./goals.storage.service";

/** Default goals dir: `dataDir("goals")`, overridable with `GOALS_DIR`. */
export function resolveGoalsDir(): string {
  return process.env.GOALS_DIR ?? dataDir("goals");
}

@Module({
  // The merge-grant route: the operator token, and the projects a company/all scope covers.
  imports: [ApprovalsModule, ProjectsModule],
  controllers: [GoalsController],
  providers: [
    { provide: GOALS_DIR, useFactory: resolveGoalsDir },
    GoalsStorageService,
    GoalStateStore,
    // The director's on-disk state: the controller serves its view/notes and removes it with the goal.
    GoalDirectorStore,
  ],
  exports: [GoalsStorageService, GoalStateStore, GoalDirectorStore, GOALS_DIR],
})
export class GoalsModule {}
