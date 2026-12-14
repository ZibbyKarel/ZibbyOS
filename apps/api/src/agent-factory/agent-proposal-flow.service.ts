import { Injectable, type OnModuleInit, Optional } from "@nestjs/common";
import type { Agent, Approval } from "@zibby/contracts";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { ActivityLogService } from "../activity/activity-log.service";
import { ApprovalsService, type ResumableRunner } from "../approvals/approvals.service";
import { GateEvaluatorService } from "../gates/gate-evaluator.service";
import { LoggerService, type ScopedLogger } from "../shared/logging/logger.service";

/** The floor-gated action name a candidate proposal is evaluated against (Phase 4d). */
const PROPOSE_ACTION = "agent.propose_new";

/** Detail max length kept short — the enrichment `summary` is a queue-card line. */
const CONTEXT_MAX_CHARS = 200;

/**
 * A `DiffHunk`-shaped preview line, mirroring `apps/web/features/approvals/approval.ts`
 * (`ApprovalPreview` kind `"diff"`) without importing across the app/api boundary —
 * this is JSON packed into the `Approval.detail` string, read back by the web's
 * `parseApprovalDetail`.
 */
interface FrontmatterPreview {
  summary: string;
  actorKind: "skill";
  glyph: "bot";
  preview: {
    kind: "diff";
    file: string;
    meta: string;
    hunks: Array<{ h: string; lines: Array<["add", string]> }>;
  };
  /**
   * NS2 F0c — tags this approval's origin for the web feed's origin chip. Only
   * `AgentProposalFlowService` sets this today (the single approvals inbox has
   * no other proposal-shaped producer left — discovery was deleted in F0a,
   * gaps stays vault-only). An older parked record without `source` renders
   * unchanged (no chip).
   */
  source: "agent-factory";
}

/** Build the enrichment JSON packed into the approval's `detail` (Phase 4d). */
function buildEnrichment(agent: Agent): FrontmatterPreview {
  const frontmatterLines = [
    `name: ${agent.name ?? agent.id}`,
    `category: ${agent.category ?? "Proposed"}`,
    `tools: [${(agent.tools ?? []).join(", ")}]`,
    "status: proposed",
    agent.description ? `description: ${agent.description}` : undefined,
  ].filter((l): l is string => Boolean(l));
  return {
    summary: `New agent proposed: "${agent.name ?? agent.id}" — ${agent.description ?? "recurring orchestrator-fallback pattern"}`,
    actorKind: "skill",
    glyph: "bot",
    preview: {
      kind: "diff",
      file: `${agent.id}.md`,
      meta: "candidate agent (proposed)",
      hunks: [
        { h: "frontmatter", lines: frontmatterLines.map((l) => ["add", l] as ["add", string]) },
      ],
    },
    source: "agent-factory",
  };
}

/**
 * The `agent-proposal` approval runner (Phase 4d) — the `ProposedTaskFlowService`
 * template applied to the Agent Factory. `propose()` writes the candidate agent
 * file (`status: "proposed"`, so it never enters a dispatchable catalog —
 * `AgentsStorageService.listActive`/Phase 4c), then evaluates `agent.propose_new`
 * through the gate. The `newAgent` autonomy row decides: `ask` parks a
 * Tier-3 approval, `deny` discards the candidate outright, `allow`/`notify` activate it
 * directly (Tier 2, recorded) — the evaluator's verdict is trusted, never bypassed. `resume()` on approve flips
 * the file to `status: "active"` (visible immediately — read-through storage,
 * Fáze 2's Zjištění 2); `cancel()` on reject deletes the candidate file, leaving
 * the approval record itself as the durable trace.
 */
@Injectable()
export class AgentProposalFlowService implements OnModuleInit, ResumableRunner {
  private readonly log: ScopedLogger;

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly gate: GateEvaluatorService,
    private readonly agents: AgentsStorageService,
    logger: LoggerService,
    @Optional() private readonly activity?: ActivityLogService,
  ) {
    this.log = logger.child(AgentProposalFlowService.name);
  }

  onModuleInit(): void {
    this.approvals.register("agent-proposal", this);
  }

  /**
   * Write the candidate `.md`, gate it, and park a Tier-3 approval, discard it on deny or
   * activate it on allow. Returns the parked approval, or null when nothing is pending
   * (discarded or already active).
   */
  async propose(candidate: Agent): Promise<Approval | null> {
    // The engine is the operator's (token-guarded) choice — an LLM-drafted candidate
    // can't pick one; it inherits the global setting.
    const draft: Agent = { ...candidate, status: "proposed" };
    delete draft.engine;
    delete draft.engineModel;
    const written = await this.agents.create(draft);
    const floor = await this.gate.floor();
    const evaluation = this.gate.evaluate(floor, {
      action: PROPOSE_ACTION,
      scope: written.id,
      context: (written.description ?? written.name ?? written.id).slice(0, CONTEXT_MAX_CHARS),
    });

    if (evaluation.decision === "deny") {
      await this.agents.delete(written.id).catch(() => {});
      this.log.info("agent proposal denied by gate; candidate discarded", { id: written.id });
      return null;
    }
    if (evaluation.decision === "allow" || evaluation.decision === "notify") {
      // The `newAgent` row says Automat: activate directly (Tier 2, reported in the briefing).
      await this.agents.update(written.id, { status: "active" });
      void this.activity?.record({
        kind: "autopilot-action",
        summary: `activated the proposed agent "${written.name ?? written.id}" without asking (New agent is Automat)`,
        refs: { action: PROPOSE_ACTION, decision: "allow", status: written.id },
      });
      this.log.info("agent proposal activated by the autonomy table", { id: written.id });
      return null;
    }

    const approval = await this.approvals.requestApproval({
      runId: written.id,
      kind: "agent-proposal",
      skill: "agent-factory",
      action: PROPOSE_ACTION,
      detail: JSON.stringify(buildEnrichment(written)),
      risk: "medium",
    });
    this.log.info("agent proposal parked for approval", { id: written.id });
    return approval;
  }

  /** Approve → flip the candidate's status to active (read-through storage — no restart needed). */
  async resume(agentId: string): Promise<void> {
    const agent = await this.agents.get(agentId).catch((): Agent | null => null);
    if (!agent || agent.status !== "proposed") {
      this.log.warn("agent-proposal resume skipped (not a pending candidate)", {
        agentId,
        status: agent?.status,
      });
      return;
    }
    await this.agents.update(agentId, { status: "active" });
    this.log.info("agent proposal approved; activated", { agentId });
  }

  /** Reject → delete the candidate file; the approval record remains as the trace. */
  cancel(agentId: string): void {
    void this.agents
      .get(agentId)
      .then((agent) => (agent.status === "proposed" ? this.agents.delete(agentId) : undefined))
      .catch(() => {});
  }
}
