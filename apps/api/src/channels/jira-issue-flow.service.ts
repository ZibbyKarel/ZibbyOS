import { randomUUID } from "node:crypto";
import { Injectable, type OnModuleInit, Optional } from "@nestjs/common";
import type { Approval } from "@zibby/contracts";
import { ApprovalsService, type ResumableRunner } from "../approvals/approvals.service";
import { ActivityLogService } from "../activity/activity-log.service";
import { AutopilotService } from "../autopilot/autopilot.service";
import { GateEvaluatorService } from "../gates/gate-evaluator.service";
import { CredentialsStore } from "../integrations/credentials.store";
import { IntegrationsStorageService } from "../integrations/integrations.storage.service";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";
import { JiraChannelAdapter } from "./adapters/jira.adapter";

export interface JiraIssueRequest {
  integrationId: string;
  summary: string;
  description?: string;
  projectKey?: string;
  /** The inbound item this issue was filed from (triage only) — stamped on the approval. */
  sourceUrl?: string;
  /** The item's project (triage only): the place the `jiraIssue` autonomy row is read at. */
  projectId?: string;
}

/** What {@link JiraIssueFlowService.file} did: parked, created at once, or refused by the table. */
export type JiraFileResult =
  | { outcome: "parked"; approval: Approval }
  | { outcome: "created"; key: string }
  | { outcome: "denied" };

/**
 * The finished-day "ZIBBY ... creates a Jira task ... and surfaces it for approval."
 * {@link file} reads the `jiraIssue` autonomy row (`jira.create_issue`) at the item's place:
 * `deny` creates nothing, `ask` (and any doubt) parks, `allow`/`notify` creates at once and
 * records it (Tier 2, shown in the briefing). {@link propose} always parks it behind a
 * `jira-issue` approval (never creating anything itself), {@link resume} performs the
 * gated POST only once the operator approves, {@link cancel} drops a rejected request.
 * This is the {@link ResumableRunner} for `jira-issue`, mirroring the proposed-task
 * and channel-reply approval seams — the gate cannot be talked around (Law 1/4).
 *
 * Pending requests are held in memory keyed by the approval's runId; the durable gate
 * is the approval record itself, so a restart that loses the map simply makes resume a
 * no-op (fail-closed — never an unapproved create).
 */
@Injectable()
export class JiraIssueFlowService implements OnModuleInit, ResumableRunner {
  private readonly log: ScopedLogger;
  private readonly adapter: JiraChannelAdapter;
  private readonly pending = new Map<string, JiraIssueRequest>();

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly integrations: IntegrationsStorageService,
    private readonly credentials: CredentialsStore,
    private readonly activity: ActivityLogService,
    logger: LoggerService,
    // Optional so Nest doesn't try to DI-resolve it — the real adapter is
    // default-constructed; a test injects one with a stub fetch.
    @Optional() adapter?: JiraChannelAdapter,
    // Optional: absent (bare unit tests) = every create parks.
    @Optional() private readonly gates?: GateEvaluatorService,
    @Optional() private readonly autopilot?: AutopilotService,
    @Optional() private readonly projects?: ProjectsStorageService,
  ) {
    this.log = logger.child(JiraIssueFlowService.name);
    this.adapter = adapter ?? new JiraChannelAdapter();
  }

  onModuleInit(): void {
    this.approvals.register("jira-issue", this);
  }

  /**
   * Create or park per the `jiraIssue` row at the project's place (root without a project).
   * Fail closed: an unreadable policy parks.
   */
  async file(req: JiraIssueRequest): Promise<JiraFileResult> {
    let decision = "ask";
    try {
      if (this.gates) {
        const project = req.projectId
          ? await this.projects?.get(req.projectId).catch(() => null)
          : null;
        const at = (await this.autopilot?.actionAt(req.projectId, project ?? null)) ?? {};
        const intent = { action: "jira.create_issue", context: req.integrationId };
        decision = (await this.gates.evaluateAt(intent, at)).decision;
      }
    } catch (err) {
      this.log.warn("jira-issue gate unreadable, parking", { error: (err as Error).message });
    }
    if (decision === "deny") {
      this.log.info("jira issue denied by the autonomy table", {
        integrationId: req.integrationId,
      });
      void this.activity.record({
        kind: "channel-approval",
        summary: `Jira issue not created (Jira issues are set to manual here) — ${req.summary}`,
        refs: { integrationId: req.integrationId, action: "jira.create_issue", status: "denied" },
      });
      return { outcome: "denied" };
    }
    if (decision === "allow" || decision === "notify") {
      const key = await this.create(req);
      if (key) {
        // Tier 2 (act, then report): reaches the briefing like any action let through without a click.
        void this.activity.record({
          kind: "autopilot-action",
          summary: `created Jira issue ${key} without asking (Jira issues are Automat) — ${req.summary}`,
          refs: {
            integrationId: req.integrationId,
            action: "jira.create_issue",
            decision: "allow",
            status: key,
          },
        });
        return { outcome: "created", key };
      }
    }
    return { outcome: "parked", approval: await this.propose(req) };
  }

  /** Park a Jira-issue create behind a Tier-3 approval. Returns the approval. */
  async propose(req: JiraIssueRequest): Promise<Approval> {
    const integration = await this.integrations.get(req.integrationId);
    if (integration.config.kind !== "jira")
      throw new Error(`integration ${req.integrationId} is not a jira integration`);
    const runId = randomUUID();
    this.pending.set(runId, req);
    const target = req.projectKey ?? integration.config.projectKey ?? req.integrationId;
    const approval = await this.approvals.requestApproval({
      runId,
      kind: "jira-issue",
      skill: "channels",
      action: "jira.create_issue",
      // Enrichment envelope (see web `parseApprovalDetail`): the summary is the
      // headline, the preview carries the full issue the operator is approving.
      detail: JSON.stringify({
        summary: `Create Jira issue in ${target}: ${req.summary}`,
        preview: {
          kind: "message",
          to: target,
          subject: req.summary,
          body: req.description ?? "",
        },
      }),
      risk: "low",
      ...(req.sourceUrl ? { sourceUrl: req.sourceUrl } : {}),
    });
    this.log.info("jira issue parked for approval", {
      integrationId: req.integrationId,
      approvalId: approval.id,
    });
    return approval;
  }

  /** Approve → perform the gated Jira-issue create exactly once. */
  async resume(runId: string): Promise<void> {
    const req = this.pending.get(runId);
    if (!req) {
      this.log.warn("jira-issue resume skipped (no pending request)", { runId });
      return;
    }
    this.pending.delete(runId);
    const key = await this.create(req);
    if (key)
      this.log.info("jira issue created on approval", { integrationId: req.integrationId, key });
  }

  /** Perform the Jira POST and record it; undefined when the account or credentials are gone. */
  private async create(req: JiraIssueRequest): Promise<string | undefined> {
    const integration = await this.integrations.get(req.integrationId).catch(() => null);
    if (!integration || integration.config.kind !== "jira") {
      this.log.warn("jira-issue create aborted (integration gone)", {
        integrationId: req.integrationId,
      });
      return undefined;
    }
    const creds = await this.credentials.read(req.integrationId);
    if (!creds) {
      this.log.warn("jira-issue create aborted (no credentials)", {
        integrationId: req.integrationId,
      });
      return undefined;
    }
    const key = await this.adapter.createIssue(integration, creds, {
      summary: req.summary,
      description: req.description,
      projectKey: req.projectKey,
    });
    void this.activity.record({
      kind: "channel-approval",
      summary: `created Jira issue ${key} — ${req.summary}`,
      refs: { integrationId: req.integrationId, action: "jira.create_issue", status: key },
    });
    return key;
  }

  /** Reject → drop the pending request (no issue is created). */
  cancel(runId: string): void {
    this.pending.delete(runId);
  }
}
