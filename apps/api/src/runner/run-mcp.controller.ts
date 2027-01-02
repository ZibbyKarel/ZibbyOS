import type { ServerResponse } from "node:http";
import { Controller, Get, Logger, Post, Req, Res, UseGuards } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type Approval, OPERATOR_QUESTION_ACTION } from "@zibby/contracts";
import { z } from "zod";
import { ApprovalsService } from "../approvals/approvals.service";
import { registerBoardTools } from "../blackboard/blackboard-mcp-tools";
import { BlackboardToolsService, type BoardCall } from "../blackboard/blackboard-tools.service";
import { registerDownloadTools } from "../downloads/download-mcp-tools";
import { DownloadToolsService } from "../downloads/download-tools.service";
import type { KbAuthedRequest } from "../kb/kb-mcp-auth.guard";
import { KbMcpAuthGuard } from "../kb/kb-mcp-auth.guard";
import { RUN_MCP_SERVER_ID } from "../mcp/mcp.storage.service";
import { registerTicketTools } from "../roadmap/ticket-mcp-tools";
import { TicketToolsService } from "../roadmap/ticket-tools.service";
import { SkipInstanceAuth } from "../instance-auth/instance-token.guard";
import {
  type DirectorRunRef,
  type DirectorToolResult,
  type DirectorToolsPort,
  GOAL_DIRECTOR_TOOLS,
} from "./run-mcp-director.port";

export { GOAL_DIRECTOR_TOOLS } from "./run-mcp-director.port";

const NO_RUN = "ask_operator only works inside a ZIBBY run.";
const NO_RUN_ADVISOR = "ask_advisor only works inside a ZIBBY run.";
const NO_ANSWER = "No answer was recorded. Decide yourself or stop.";
const NO_ADVISOR =
  "No advisor is available for this run. Call mcp__zibby-run__ask_operator instead.";

/**
 * TODO 9 — DI token of the phase advisor (`PhaseAdvisorService`, provided by
 * `WorkflowsModule`). Resolved lazily through `ModuleRef`: `WorkflowsModule` imports
 * this module, so a constructor dependency would be circular.
 */
export const PHASE_ADVISOR = "PHASE_ADVISOR";

/** What `ask_advisor` needs from the advisor: ask the live phase's advisor of a run. */
export interface PhaseAdvisorPort {
  ask(workflowRunId: string, question: string): Promise<string>;
}

/** The question an `operator.question` approval carries (the hook's JSON `summary`). */
function summaryOf(detail: string): string {
  try {
    const parsed: unknown = JSON.parse(detail);
    const summary = (parsed as { summary?: unknown } | null)?.summary;
    return typeof summary === "string" ? summary : detail;
  } catch {
    return detail;
  }
}

/** The newest approved answer to `question` asked by `runId` (or one of its stages). */
export function findAnswer(
  approved: readonly Approval[],
  runId: string,
  question: string,
): Approval | undefined {
  const q = question.trim();
  return approved
    .filter(
      (a) =>
        a.action === OPERATOR_QUESTION_ACTION &&
        // A stage's header carries the workflow run id; its approval the stage run id.
        // An agent's header carries `${agentId}_${startedMs}` (the pid is unknown at
        // spawn); its approval the core id `${agentId}_${startedMs}_${pid}` — only a
        // bare numeric pid may follow, so no other run's id can match.
        (a.runId === runId ||
          a.runId.startsWith(`${runId}.`) ||
          (a.kind === "agent" &&
            a.runId.startsWith(`${runId}_`) &&
            /^\d+$/.test(a.runId.slice(runId.length + 1)))) &&
        summaryOf(a.detail) === q,
    )
    .sort((a, b) => (b.decidedAt ?? "").localeCompare(a.decidedAt ?? ""))[0];
}

/**
 * The `zibby-run` MCP server (D-ASK), hosted in-process like `KbMcpController`. Tools:
 * `ask_operator({ question })` and (TODO 9) `ask_advisor({ question })`, see below, plus the
 * agent blackboard (`board_*`, `../blackboard`). The asking itself is NOT done here: the
 * PreToolUse hook classifies the call as `operator.question` (a locked ask:human
 * floor), so the run holds on an approval until the operator answers it through
 * `POST /approvals/:id/answer`. Only once that gate releases does this handler run,
 * and it just reads the stored answer back. It never waits, never answers on its
 * own, and fails closed: only the RUN token with a run id gets an answer.
 */
@Controller()
@SkipInstanceAuth()
export class RunMcpController {
  private readonly logger = new Logger(RunMcpController.name);

  constructor(
    private readonly approvals: ApprovalsService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private advisor(): PhaseAdvisorPort | null {
    try {
      return this.moduleRef.get<PhaseAdvisorPort>(PHASE_ADVISOR, { strict: false });
    } catch {
      return null;
    }
  }

  /**
   * The download tools; null when `DownloadsModule` is not mounted. Looked up lazily so the
   * runner module keeps working without the app-wide modules the download queue needs.
   */
  private downloadTools(): DownloadToolsService | null {
    try {
      return this.moduleRef.get(DownloadToolsService, { strict: false });
    } catch {
      return null;
    }
  }

  /** The ticket tools; null when `RoadmapModule` is not mounted. Lazy like {@link downloadTools}. */
  private ticketTools(): TicketToolsService | null {
    try {
      return this.moduleRef.get(TicketToolsService, { strict: false });
    } catch {
      return null;
    }
  }

  /** The blackboard tools; null when `BlackboardModule` is not mounted. Lazy like the others. */
  private boardTools(): BlackboardToolsService | null {
    try {
      return this.moduleRef.get(BlackboardToolsService, { strict: false });
    } catch {
      return null;
    }
  }

  /** The goal director's tool handlers (GoalEngineModule); null when it is not mounted. */
  private directorTools(): DirectorToolsPort | null {
    try {
      return this.moduleRef.get<DirectorToolsPort>(GOAL_DIRECTOR_TOOLS, { strict: false });
    } catch {
      return null;
    }
  }

  @Post("api/runs/mcp")
  @UseGuards(KbMcpAuthGuard)
  async handle(@Req() req: KbAuthedRequest, @Res() res: ServerResponse): Promise<void> {
    // The chat token carries no run → treated like a missing run id (fail closed).
    // Only a run id the guard verified (`X-Zibby-Run-Sig`); a forged one is no run id.
    const runId = req.kbCaller === "run" ? req.kbRunId : undefined;
    // A board call may be held open for an answer; it must let go when the client does.
    const gone = new AbortController();
    const maxWait = Number(req.headers["x-zibby-max-wait"]);
    const call: BoardCall | undefined = runId
      ? {
          runId,
          ...(req.kbStageId ? { phaseId: req.kbStageId } : {}),
          ...(maxWait > 0 ? { maxWaitSeconds: maxWait } : {}),
          signal: gone.signal,
        }
      : undefined;
    const server = this.buildServer(runId, call);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      gone.abort();
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, (req as { body?: unknown }).body);
    } catch (error) {
      this.logger.error(`run mcp request failed: ${String(error)}`);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32603, message: "Internal server error" },
            id: null,
          }),
        );
      }
    }
  }

  @Get("api/runs/mcp")
  rejectGet(@Res() res: ServerResponse): void {
    res.statusCode = 405;
    res.setHeader("Allow", "POST");
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed." },
        id: null,
      }),
    );
  }

  private buildServer(runId: string | undefined, call?: BoardCall): McpServer {
    const server = new McpServer({ name: RUN_MCP_SERVER_ID, version: "1.0.0" });
    server.registerTool(
      "ask_operator",
      {
        description:
          "Ask the operator ONE concrete question you cannot answer yourself. Blocks until answered.",
        inputSchema: { question: z.string().min(1).max(2000) },
      },
      async ({ question }) => {
        if (!runId) return { isError: true, content: [{ type: "text", text: NO_RUN }] };
        const answered = findAnswer(await this.approvals.list("approved"), runId, question);
        const text = answered?.reason ? `The operator answered:\n${answered.reason}` : NO_ANSWER;
        return { content: [{ type: "text", text }] };
      },
    );
    // TODO 9: NOT gated by the approval hook (no `operator.question` floor) — it asks a
    // model, not the operator. Every path it can't settle sends the agent on to
    // ask_operator, so the operator's gate is never bypassed.
    server.registerTool(
      "ask_advisor",
      {
        description:
          "Before deviating from the plan in a way that changes the outcome (different files or behaviour, a skipped check, a generator not run), ask the phase advisor ONE concrete question. It answers from the planner's context. Scope or acceptance-criteria decisions still go to ask_operator.",
        inputSchema: { question: z.string().min(1).max(4000) },
      },
      async ({ question }) => {
        if (!runId) return { isError: true, content: [{ type: "text", text: NO_RUN_ADVISOR }] };
        const advisor = this.advisor();
        const text = advisor ? await advisor.ask(runId, question) : NO_ADVISOR;
        return { content: [{ type: "text", text }] };
      },
    );
    // Proposing only parks an approval, so no gate rule is involved; a verified run id is required.
    const downloads = this.downloadTools();
    if (runId && downloads) registerDownloadTools(server, downloads, { requestedBy: runId });
    // Filing only creates a `triage` ticket, which nothing starts; the project comes from the run.
    const tickets = this.ticketTools();
    if (runId && tickets) registerTicketTools(server, tickets, runId);
    // Notes between runs: scope and author come from the verified run; they gate nothing.
    const board = this.boardTools();
    if (call && board) registerBoardTools(server, board, call);
    this.registerDirectorTools(server, runId);
    return server;
  }

  /**
   * The goal director's tools (`goal_get` … `finish_turn`) — ONLY for a run the director run
   * registry knows (`GoalDirectorToolsService.resolve`); any other run, the chat token and a
   * missing header see exactly the tools above. The handlers enforce their own gates
   * server-side (the engine's action executor, the verifier); the PreToolUse hook does not
   * classify `zibby-run` calls (BUILTIN_MCP_SERVERS), so they are not opaque `mcp.write` asks.
   * Each call resolves the run again, so an unregistered run stops working at once.
   */
  private registerDirectorTools(server: McpServer, runId: string | undefined): void {
    const tools = this.directorTools();
    if (!tools || !runId || !tools.resolve(runId)) return;
    const NO_DIRECTOR = "This run is not a goal director run (any more).";
    const run = async (
      handler: (ref: DirectorRunRef, tools: DirectorToolsPort) => Promise<DirectorToolResult>,
    ) => {
      const ref = tools.resolve(runId);
      if (!ref) return { isError: true, content: [{ type: "text" as const, text: NO_DIRECTOR }] };
      try {
        const out = await handler(ref, tools);
        return {
          ...(out.isError ? { isError: true } : {}),
          content: [{ type: "text" as const, text: out.text }],
        };
      } catch (error) {
        this.logger.error(`director tool failed: ${String(error)}`);
        return {
          isError: true,
          content: [
            { type: "text" as const, text: "The tool failed; try again or finish the turn." },
          ],
        };
      }
    };
    server.registerTool(
      "goal_get",
      {
        description:
          "The current goal: outcome, predicate, budget left, instance state, criteria with pass status, the ledger and the latest journal. Call at the start of a turn and whenever you need a refresh.",
        inputSchema: {},
      },
      () => run((ref, t) => t.goalGet(ref)),
    );
    server.registerTool(
      "catalog_list",
      {
        description:
          "The agents, workflows, skills and loops ZIBBY can start (id, name, one line). A goal_act start-task targetId must come from here.",
        inputSchema: {},
      },
      () => run((_ref, t) => t.catalogList()),
    );
    server.registerTool(
      "criteria_define",
      {
        description:
          "Define or extend the explicit success criteria of the goal. New ids are added; a criterion that has not passed may be reworded; a passed one never changes. Only the verifier sets pass/fail.",
        inputSchema: {
          criteria: z
            .array(
              z.object({
                id: z.string().min(1).max(64),
                text: z.string().min(1).max(2000),
                verify: z.object({
                  kind: z.enum(["judge", "command", "operator"]),
                  spec: z.string().min(1).max(2000),
                }),
              }),
            )
            .min(1)
            .max(50),
        },
      },
      ({ criteria }) => run((ref, t) => t.criteriaDefine(ref, criteria)),
    );
    server.registerTool(
      "ledger_write",
      {
        description:
          "Replace the goal's ledger (markdown, max 20000 chars): your plan, facts, open questions. It is shown to you on the next turn.",
        inputSchema: { markdown: z.string().max(100_000) },
      },
      ({ markdown }) => run((ref, t) => t.ledgerWrite(ref, markdown)),
    );
    server.registerTool(
      "journal_append",
      {
        description: "Append one line to the append-only journal (decisions, findings).",
        inputSchema: { text: z.string().min(1).max(4000) },
      },
      ({ text }) => run((ref, t) => t.journalAppend(ref, text)),
    );
    server.registerTool(
      "goal_act",
      {
        description:
          "Do ONE thing in ZIBBY: an action object {type: note|report|wait|park|start-task|run-loop|pr-action|message|update-checklist|triage-ticket, ...}. It runs through the same checks as the planner's actions (ceiling, autonomy level, budget, idempotency). Omit actionId and one is generated. done, merge and propose are refused: use request_verification to finish.",
        inputSchema: { action: z.record(z.string(), z.unknown()) },
      },
      ({ action }) => run((ref, t) => t.goalAct(ref, action)),
    );
    server.registerTool(
      "get_run",
      {
        description:
          "Status, outcome and summary (max 2000 chars) of a task or run this goal started. Give taskId or runId.",
        inputSchema: {
          taskId: z.string().min(1).max(200).optional(),
          runId: z.string().min(1).max(200).optional(),
        },
      },
      (input) => run((ref, t) => t.getRun(ref, input)),
    );
    server.registerTool(
      "request_verification",
      {
        description:
          "Ask the independent verifier whether the criteria hold (all open ones, or the given ids). When every criterion passes the goal is done. Judge/command criteria are verified; operator criteria wait for the operator. Returns at once: the verification runs in the background and the verdicts appear in the criteria and your next wake brief, so finish the turn after asking.",
        inputSchema: { criterionIds: z.array(z.string().min(1)).max(50).optional() },
      },
      ({ criterionIds }) => run((ref, t) => t.requestVerification(ref, criterionIds)),
    );
    server.registerTool(
      "finish_turn",
      {
        description:
          "End this turn: a short summary, whether it made progress, optionally when to wake you next (ISO date-time, at least 5 minutes ahead) and a question only the operator can answer. Call it last.",
        inputSchema: {
          summary: z.string().min(1).max(4000),
          progress: z.boolean(),
          nextWakeAt: z.string().min(1).max(64).optional(),
          question: z.string().max(2000).optional(),
        },
      },
      (input) => run((ref, t) => t.finishTurn(ref, input)),
    );
  }
}
