import { Module } from "@nestjs/common";
import { ApprovalsModule } from "../approvals/approvals.module";
import { BudgetModule } from "../budget/budget.module";
import { GitHostModule } from "../git-host/git-host.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { ProjectsModule } from "../projects/projects.module";
import { ResolvedProjectModule } from "../projects/resolved-project.module";
import { dataDir } from "../shared/data-dir";
import { TasksModule } from "../tasks/tasks.module";
import { TeamsModule } from "../teams/teams.module";
import { WorkspaceModule } from "../workspace/workspace.module";
import { INBOX_STATE_FILE, InboxStateStore } from "./inbox-state.store";
import { InboxAddressCommentsService } from "./inbox-address-comments.service";
import { InboxCiTriageService } from "./inbox-ci-triage.service";
import { InboxFixCiService } from "./inbox-fix-ci.service";
import { InboxIssuesService } from "./inbox-issues.service";
import { InboxPrDiffService } from "./inbox-pr-diff.service";
import { InboxPrThreadsService } from "./inbox-pr-threads.service";
import { InboxRebaseService } from "./inbox-rebase.service";
import { InboxStackUpdateService } from "./inbox-stack-update.service";
import { InboxReviewService } from "./inbox-review.service";
import { InboxController } from "./inbox.controller";
import { InboxService } from "./inbox.service";
import { PrAutomationService } from "./pr-automation.service";
import { PrReplyRewriteService } from "./pr-reply-rewrite.service";

export function resolveInboxStateFile(): string {
  return process.env.INBOX_STATE_FILE ?? dataDir("inbox-state.json");
}

/** Inbox (docs/api/inbox.md). `RoadmapStore`/`RoadmapGateService` come from the @Global RoadmapModule. */
@Module({
  // TasksModule + ApprovalsModule + WorkspaceModule (todo-11): the rebase and address-comments flows also push from a run's worktree.
  // (Phase 129 P2: the review flow creates a task and runs the `pr-review` approval kind.) None import this module — no cycle.
  imports: [
    ProjectsModule,
    BudgetModule,
    ResolvedProjectModule,
    IntegrationsModule,
    GitHostModule,
    TasksModule,
    ApprovalsModule,
    WorkspaceModule,
    TeamsModule, // configured team slugs for the team-review search; TeamsModule imports MemoryModule (KB registry)
  ],
  controllers: [InboxController],
  providers: [
    { provide: INBOX_STATE_FILE, useFactory: resolveInboxStateFile },
    InboxStateStore,
    InboxIssuesService,
    InboxService,
    InboxReviewService,
    InboxRebaseService,
    InboxStackUpdateService,
    InboxAddressCommentsService,
    InboxFixCiService,
    InboxCiTriageService,
    InboxPrDiffService,
    InboxPrThreadsService,
    PrReplyRewriteService,
    // todo-16 — the PR automation heartbeat. AutonomyService (automation tree), SystemConfigStore,
    // WatcherHealthRegistry and ActivityLogService are all @Global — no new import, no cycle.
    PrAutomationService,
  ],
  // The goal engine's `pr-action` and PR facts (GoalEngineModule imports this; nothing here imports it).
  exports: [
    InboxService,
    InboxReviewService,
    InboxAddressCommentsService,
    InboxFixCiService,
    InboxPrThreadsService,
  ],
})
export class InboxModule {}
