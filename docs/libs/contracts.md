# Contracts (@zibby/contracts)

**Path:** `libs/contracts/src/`
**Import alias:** `@zibby/contracts`

`libs/contracts` is the **single source of truth** for API types and shape —
both server and client import it. No codegen, no duplication.

## What it contains

Each domain has its own folder with:

- `<domain>.schema.ts` — Zod schemas + TypeScript types (derived via `z.infer`)
- `<domain>.contract.ts` — a ts-rest router with HTTP methods, endpoints, and
  body/query/response types

All exports are re-exported from `libs/contracts/src/index.ts`.

## Domains

40 domain folders exist today under `libs/contracts/src/` (every one below,
excluding the composite `app.contract.ts` and the shared `common.schema.ts`):

| Folder                | Key schema(s)                                                                                                                     | Contract                                                                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agents/`             | `AgentSchema`, `AgentRunSchema`                                                                                                   | Agent CRUD + runs                                                                                                                                                              |
| `blackboard/`         | `BlackboardRecordSchema`                                                                                                          | Agent blackboard, operator side (see `docs/api/blackboard.md`)                                                                                                                 |
| `categories/`         | `CategorySchema`                                                                                                                  | Agent/skill/project categories                                                                                                                                                 |
| `skills/`             | `SkillSchema`                                                                                                                     | Skill CRUD                                                                                                                                                                     |
| `hooks/`              | `HookSchema`                                                                                                                      | Hook catalog CRUD                                                                                                                                                              |
| `mcp/`                | `McpServerSchema`                                                                                                                 | MCP server catalog CRUD                                                                                                                                                        |
| `commands/`           | `CommandSchema`                                                                                                                   | Slash-command catalog CRUD                                                                                                                                                     |
| `projects/`           | `ProjectSchema`                                                                                                                   | Projects                                                                                                                                                                       |
| `companies/`          | `CompanySchema`                                                                                                                   | Company registry CRUD — the super-entity above `Project`                                                                                                                       |
| `teams/`              | `TeamSchema`, `KnowledgeBaseSourceSchema`                                                                                         | Team CRUD — the layer between `Company` and `Project` that owns a read-only knowledge base; see `docs/api/teams.md`                                                            |
| `workflows/`          | `WorkflowSchema`, `WorkflowRunSchema`, `StageVerdictSchema`                                                                       | Workflow CRUD + runs                                                                                                                                                           |
| `goals/`              | `GoalSchema`, `GoalStateSchema`, `GOAL_PRESETS`                                                                                   | Goals (mandates): definitions, state, roll-up, presets                                                                                                                         |
| `loops/`              | `LoopSchema`, `LoopRunSchema`                                                                                                     | Loop-engine loop definitions + runs                                                                                                                                            |
| `approvals/`          | `ApprovalSchema`                                                                                                                  | Approval queue                                                                                                                                                                 |
| `artifacts/`          | `ArtifactSchema`                                                                                                                  | Durable artifact provenance registry                                                                                                                                           |
| `canvas/`             | `CanvasMetaSchema`, `CANVAS_ID_PATTERN`                                                                                           | Chat canvas metadata (read-only); see `docs/api/canvas.md`                                                                                                                     |
| `discovery/`          | `ProposalSchema`                                                                                                                  | Triaged proposal → task flow                                                                                                                                                   |
| `gates/`              | `GateRuleSchema`, `MatchConditionSchema`, `ResolveSchema` (plus the nested `gate-rules.contract.ts` for the global rule catalog)  | Gate rules                                                                                                                                                                     |
| `memory/`             | `NoteSchema`, `IndexEntrySchema`, `MemoryGraphSchema`                                                                             | Vault operations                                                                                                                                                               |
| `machine/`            | machine-action schemas                                                                                                            | Propose-only machine actions + open-maps                                                                                                                                       |
| `monitors/`           | `MonitorSchema`                                                                                                                   | CI/CD monitor adapters                                                                                                                                                         |
| `automations/`        | `AutomationSchema`, `SignalSchema`                                                                                                | Scheduled automations                                                                                                                                                          |
| `integrations/`       | `IntegrationSchema`                                                                                                               | Channel integrations                                                                                                                                                           |
| `channels/`           | `ChannelItemSchema`                                                                                                               | Inbound channel items                                                                                                                                                          |
| `mandate/`            | `MandateSchema`                                                                                                                   | Autonomy scope                                                                                                                                                                 |
| `operator-channel/`   | `OperatorChannelSettingsSchema`, `OperatorChannelStatusSchema`, `OperatorDeliveryEntrySchema`                                     | Slack operator DM — outbound notifications (see `docs/api/operator-channel.md`)                                                                                                |
| `web-push/`           | `WebPushSubscriptionSchema`, `WebPushPublicKeySchema`, `WebPushUnsubscribeSchema`                                                 | Browser push subscriptions (see `docs/api/web-push.md`)                                                                                                                        |
| `ai-providers/`       | `AiProvidersStatusSchema`, `SetOpenAiKeyInputSchema`                                                                              | Global AI provider keys, OpenAI for now (see `docs/api/ai-providers.md`)                                                                                                       |
| `autonomy/`           | `AutonomyStateSchema`, `AutonomyStatusSchema`, `SetAutonomyInputSchema`                                                           | Autonomy overlay switch (see `docs/api/autopilot.md`)                                                                                                                          |
| `health/`             | `HealthStatusSchema`                                                                                                              | System health status                                                                                                                                                           |
| `instance-auth/`      | `InstanceAuthErrorSchema`, `INSTANCE_TOKEN_HEADER`, `INSTANCE_TOKEN_COOKIE`                                                       | Instance token session routes (see `docs/api/instance-auth.md`)                                                                                                                |
| `departments/`        | `DepartmentSchema`, `DepartmentWithStatusSchema`                                                                                  | GAIA-style federation registry (8 named departments) + status                                                                                                                  |
| `self/`               | `SelfStatusSchema`, `SelfUpdateResultSchema`                                                                                      | The ZIBBY install repo's own freshness + operator-triggered self-update                                                                                                        |
| `self-knowledge/`     | `SelfKnowledgeSchema`, `SelfKnowledgeSectionsSchema`                                                                              | The machine-generated self-knowledge snapshot (read-only; regeneration is a CLI concern)                                                                                       |
| `limits/`             | `LimitsSchema`                                                                                                                    | Budget and rate limits                                                                                                                                                         |
| `system/`             | system-config schemas                                                                                                             | Runtime system config + policy floor                                                                                                                                           |
| `pins/`               | `PinSchema`                                                                                                                       | Quick-launch pins                                                                                                                                                              |
| `notes/`              | `NoteFileSchema`, `NotePinsSchema`                                                                                                | Vault notes by path + pinned set (Kartotéka widget)                                                                                                                            |
| `project-health/`     | `ProjectHealthStatusSchema`, `ProjectHealthQuerySchema`, `AnalyzeProjectHealthResultSchema`                                       | Per-project health-check state + analyze (TODO 11, see `docs/api/project-health.md`)                                                                                           |
| `inventory/`          | `MachineInventorySchema`, `InventoryMcpServerSchema`, `InventorySkillSchema`, `InventoryPluginSchema`, `InstallSkillResultSchema` | Read-only Claude Code MCP/skills/plugins scan + ZIBBY skill install (TODO 13, see `docs/api/inventory.md`)                                                                     |
| `proposals/`          | `ProposalSchema`, `ProposalSourceSchema`, `ProposalConfidenceSchema`, `ProposalStatusSchema`, `DecideProposalInputSchema`         | Structured automation proposals — list / dismiss / edit (TODO 14, see `docs/api/proposals.md`)                                                                                 |
| `quick-actions/`      | `QuickActionSchema`                                                                                                               | Bridge one-click task definitions (see `docs/api/quick-actions.md`)                                                                                                            |
| `browser-live/`       | `BrowserLiveEventSchema`                                                                                                          | Live read-only view of Zibby's headless chat browser (see `docs/api/browser-live.md`)                                                                                          |
| `downloads/`          | `DownloadBatchSchema`, `DownloadItemSchema`, `DownloadProviderInfoSchema`, `DownloadAccountStatusSchema`                          | File hoster downloads: propose, pause / cancel / retry; started by the `download-batch` approval; provider accounts (`downloadAccountsContract`) (see `docs/api/downloads.md`) |
| `connected-services/` | `ConnectedServiceSchema`                                                                                                          | Services ZIBBY signs in to via per-service Chrome profiles (see `docs/api/connected-services.md`)                                                                              |
| `marketplaces/`       | `MarketplaceSchema`, `MarketplaceDetailSchema`, `MarketplaceSkillSchema`                                                          | Connected Claude Code plugin marketplaces (see `docs/api/marketplaces.md`)                                                                                                     |
| `roadmap/`            | `RoadmapItemSchema`, `RoutingProposalSchema`                                                                                      | Per-project delivery roadmap (Phase 125) + the global level-mapping table + NS2 F10's parked Tier-3 routing question                                                           |
| `inbox/`              | `InboxRoadmapItemSchema`, `InboxPrSchema`, `InboxStateSchema`                                                                     | Cross-project Inbox: scoped roadmap items, the operator's GitHub PRs, hidden state (see `docs/api/inbox.md`)                                                                   |
| `tasks/`              | `ScheduledTaskSchema`, `TaskRoutingSchema`, `RoutingAlternativeSchema`, `TaskRunSchema` (`task-run.schema.ts`)                    | Deferred tasks + the unified run surface (`task-runs.contract.ts`)                                                                                                             |
| `activity/`           | `ActivityEntrySchema`, `ActivityKindSchema`, `ActivityRefsSchema` (plus `activity-view.schema.ts`)                                | Audit log + view config                                                                                                                                                        |
| `briefing/`           | `BriefingItemSchema`                                                                                                              | Briefing                                                                                                                                                                       |
| `budget/`             | `BudgetSchema`                                                                                                                    | Spend ledger and caps                                                                                                                                                          |
| `chat/`               | chat message/session schemas                                                                                                      | Chat-first interface backend                                                                                                                                                   |
| `speech/`             | `SpeechSynthesizeInputSchema`, `SpeechVoiceSchema`, `SpeechStatusSchema`                                                          | Thin proxy in front of the local `speakd` TTS daemon                                                                                                                           |
| `review-learning/`    | `ReviewRuleSchema`, `ReviewRuleOccurrenceSchema`, `ReviewRulesFileSchema`                                                         | Rules learned from PR code-review comments (see `docs/api/review-learning.md`)                                                                                                 |
| `registries/`         | `RegistryBindingsSchema`                                                                                                          | ZB-11 — derived "Bound in" department data for the skills/mcp/hooks/commands registries (see `docs/api/extensibility.md`)                                                      |

## Shared schema (common.schema.ts)

```typescript
// Error response body
const ErrorSchema = z.object({ message: z.string() });

// ISO 8601 date-time, used for every timestamp field across the contracts
const IsoDateTimeSchema = z.string().datetime();

// Shared run lifecycle, across every run kind (agent, skill, workflow stage).
// `awaiting-approval` and `paused-limit` are both *safe paused states* —
// `paused-limit` has no live child; a mid-run `awaiting-approval` may keep one
// (reattached at boot). Each survives a restart rather than being reconciled
// to `interrupted`.
const RunStatusSchema = z.enum([
  "running",
  "done",
  "error",
  "interrupted",
  "awaiting-approval",
  "paused-limit",
]);

// Risk hint (display-only — the gate policy engine decides; `risk` only colors the UI badge)
const RiskSchema = z.enum(["low", "medium", "high"]);

// Git worktree a run owns
const WorkspaceSchema = z.object({
  branch: z.string(),
  path: z.string(),
  baseRef: z.string(),
});
```

## How ts-rest works

### Contract definition (libs/contracts)

```typescript
// libs/contracts/src/agents/agents.contract.ts
import { initContract } from "@ts-rest/core";
import { z } from "zod";
import { AgentSchema, CreateAgentInputSchema } from "./agent.schema";

const c = initContract();

export const agentsContract = c.router({
  listAgents: {
    method: "GET",
    path: "/agents",
    responses: { 200: z.array(AgentSchema) },
  },
  createAgent: {
    method: "POST",
    path: "/agents",
    body: CreateAgentSchema,
    responses: {
      201: AgentSchema,
      409: ErrorSchema,
    },
  },
  // ...
});
```

### Server implementation (apps/api)

```typescript
// apps/api/src/agents/agents.controller.ts
@Controller()
export class AgentsController {
  constructor(private readonly service: AgentsStorageService) {}

  @TsRestHandler(agentsContract)
  async handler() {
    return tsRestHandler(agentsContract, {
      listAgents: async () => {
        const agents = await this.service.list();
        return { status: 200 as const, body: agents };
      },
      createAgent: async ({ body }) => {
        const agent = await this.service.create(body);
        return { status: 201 as const, body: agent };
      },
    });
  }
}
```

### Client call (apps/web)

```typescript
// apps/web/state/api.ts
import { initTsrReactQuery } from "@ts-rest/react-query/v5";
import { appContract } from "@zibby/contracts";

export const apiClient = initTsrReactQuery(appContract, {
  baseUrl: API_URL,
  baseHeaders: { accept: "application/json" },
  validateResponse: true,
});

// In a hook:
const { data } = apiClient.agents.listAgents.useQuery({
  queryKey: ["agents"],
  select: selectApiResponseBody,
});
```

## Validation

- Every schema is Zod → runtime validation with no extra codegen overhead
- ts-rest validates body/query automatically on both server and client
- Invalid input → HTTP 400/422 with an `ErrorSchema` body
- Tests live in `*.contract.test.ts` files (e.g. `agents.contract.test.ts`,
  `gate-rules.contract.test.ts`)

## ID regex conventions

```typescript
// Agent, workflow, skill id
const AGENT_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

// Note id (vault)
const NoteIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,119}$/);

// Gate rule id
const GateRuleIdSchema = z.string().regex(/^[a-zA-Z0-9._-]+$/);
```

Filesystem-safe identifiers — no path separators, no `..`.

## App contract (app.contract.ts)

The composite router that merges every domain contract:

```typescript
export const appContract = c.router({
  agents: agentsContract,
  agentRuns: agentRunsContract, // now just GET /agents/running (catalog liveness)
  categories: categoriesContract,
  skills: skillsContract,
  skillCategories: skillCategoriesContract,
  hooks: hooksContract,
  commands: commandsContract,
  projects: projectsContract,
  projectCategories: projectCategoriesContract,
  companies: companiesContract,
  teams: teamsContract,
  workflows: workflowsContract,
  workflowRuns: workflowRunsContract, // now just GET /workflows/runs (catalog liveness)
  goals: goalsContract,
  loops: loopsContract,
  approvals: approvalsContract,
  artifacts: artifactsContract,
  canvas: canvasContract,
  discovery: discoveryContract,
  gates: gatesContract,
  gateRules: gateRulesContract,
  memory: memoryContract,
  machine: machineContract,
  monitors: monitorsContract,
  automations: automationsContract,
  integrations: integrationsContract,
  mcpServers: mcpContract,
  channels: channelsContract,
  mandate: mandateContract,
  health: healthContract,
  instanceAuth: instanceAuthContract,
  departments: departmentsContract,
  self: selfContract,
  selfKnowledge: selfKnowledgeContract,
  limits: limitsContract,
  tasks: tasksContract,
  taskRuns: taskRunsContract, // unified run surface: /api/tasks/runs/*
  system: systemContract,
  pins: pinsContract,
  downloads: downloadsContract,
  projectHealth: projectHealthContract,
  quickActions: quickActionsContract,
  activity: activityContract,
  activityView: activityViewContract,
  briefing: briefingContract,
  budget: budgetContract,
  chat: chatContract,
  speech: speechContract,
  // ... (no loopRunsContract — loop runs live on taskRuns)
});
```

Used to generate OpenAPI documentation in `main.ts`.

> **Unified run surface.** Per-kind run routes (`POST /:id/run`, run history,
> detail, logs, stop, resume, delete, artifacts) were removed. A run is
> started only via a task (`POST /api/tasks`), and every operation on a run
> lives on `taskRunsContract` under `/api/tasks/runs/*`. `agentRunsContract`
> and `workflowRunsContract` only keep their liveness listings; the former
> `loopRunsContract` was removed entirely — loop runs share the task-run
> surface. The run **schemas** (`AgentRunSchema`, `WorkflowRunSchema`,
> `LoopRunSchema`) remain and are shared via `task-run.schema`.
