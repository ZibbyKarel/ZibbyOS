import { initContract } from "@ts-rest/core";
import { activityContract } from "./activity/activity.contract";
import { activityViewContract } from "./activity/activity-view.contract";
import { aiProvidersContract } from "./ai-providers/ai-providers.contract";
import { agentRunsContract, agentsContract } from "./agents/agents.contract";
import { briefingContract } from "./briefing/briefing.contract";
import { budgetContract } from "./budget/budget.contract";
import { chatContract } from "./chat/chat.contract";
import { filesContract } from "./files/files.contract";
import { registriesContract } from "./registries/registries.contract";
import { approvalsContract } from "./approvals/approvals.contract";
import { artifactsContract } from "./artifacts/artifacts.contract";
import { canvasContract } from "./canvas/canvas.contract";
import { gatesContract } from "./gates/gate.contract";
import { gateRulesContract } from "./gates/gate-rules.contract";
import { automationsContract } from "./automations/automations.contract";
import { channelsContract } from "./channels/channels.contract";
import { commandsContract } from "./commands/commands.contract";
import { companiesContract } from "./companies/companies.contract";
import { teamsContract } from "./teams/teams.contract";
import { integrationsContract } from "./integrations/integrations.contract";
import { mandateContract } from "./mandate/mandate.contract";
import { receiptsContract } from "./receipts/receipts.contract";
import { mcpContract } from "./mcp/mcp.contract";
import { memoryContract } from "./memory/memory.contract";
import { machineContract } from "./machine/machine.contract";
import { releaseContract } from "./release/release.contract";
import { monitorsContract } from "./monitors/monitors.contract";
import {
  categoriesContract,
  projectCategoriesContract,
  skillCategoriesContract,
} from "./categories/categories.contract";
import { healthContract } from "./health/health.contract";
import { instanceAuthContract } from "./instance-auth/instance-auth.contract";
import { departmentsContract } from "./departments/departments.contract";
import { notificationsContract } from "./notifications/notifications.contract";
import { operatorChannelContract } from "./operator-channel/operator-channel.contract";
import { webPushContract } from "./web-push/web-push.contract";
import { autopilotContract } from "./autopilot/autopilot.contract";
import { initiativeContract } from "./initiative/initiative.contract";
import { selfContract } from "./self/self.contract";
import { selfKnowledgeContract } from "./self-knowledge/self-knowledge.contract";
import { hooksContract } from "./hooks/hooks.contract";
import { limitsContract } from "./limits/limits.contract";
import { workflowRunsContract, workflowsContract } from "./workflows/workflows.contract";
import { goalsContract } from "./goals/goals.contract";
import { loopsContract } from "./loops/loops.contract";
import { notesContract } from "./notes/notes.contract";
import { connectedServicesContract } from "./connected-services/connected-services.contract";
import { downloadAccountsContract } from "./downloads/download-accounts.contract";
import { downloadCollectorContract } from "./downloads/download-collector.contract";
import { downloadsContract } from "./downloads/downloads.contract";
import { pinsContract } from "./pins/pins.contract";
import { projectHealthContract } from "./project-health/project-health.contract";
import { projectCiContract } from "./project-ci/project-ci.contract";
import { inventoryContract } from "./inventory/inventory.contract";
import { proposalsContract } from "./proposals/proposals.contract";
import { quickActionsContract } from "./quick-actions/quick-actions.contract";
import { marketplacesContract } from "./marketplaces/marketplaces.contract";
import { todoContract } from "./todo/todo.contract";
import { projectsContract } from "./projects/projects.contract";
import { reviewLearningContract } from "./review-learning/review-learning.contract";
import { roadmapContract } from "./roadmap/roadmap.contract";
import { inboxContract } from "./inbox/inbox.contract";
import { externalSkillsContract } from "./skills/external-skills.contract";
import { skillsContract } from "./skills/skills.contract";
import { speechContract } from "./speech/speech.contract";
import { systemContract } from "./system/system.contract";
import { tasksContract } from "./tasks/tasks.contract";
import { taskRunsContract } from "./tasks/task-runs.contract";

const c = initContract();

/**
 * The whole API as one nested router — every resource contract under a named key.
 * Clients (the `@ts-rest/react-query` `tsr`, an imperative `@ts-rest/core` client,
 * the OpenAPI generator) take this single object and expose each resource as
 * `…​.health.getHealth`, `…​.agents.listAgents`, etc. Each child keeps its own
 * `pathPrefix: "/api"`, so nesting changes the call-site shape, not the URLs.
 */
export const appContract = c.router({
  agents: agentsContract,
  agentRuns: agentRunsContract,
  categories: categoriesContract,
  skills: skillsContract,
  externalSkills: externalSkillsContract,
  skillCategories: skillCategoriesContract,
  hooks: hooksContract,
  commands: commandsContract,
  projects: projectsContract,
  projectCategories: projectCategoriesContract,
  companies: companiesContract,
  teams: teamsContract,
  workflows: workflowsContract,
  workflowRuns: workflowRunsContract,
  goals: goalsContract,
  loops: loopsContract,
  approvals: approvalsContract,
  artifacts: artifactsContract,
  canvas: canvasContract,
  reviewLearning: reviewLearningContract,
  gates: gatesContract,
  gateRules: gateRulesContract,
  memory: memoryContract,
  machine: machineContract,
  monitors: monitorsContract,
  rel: releaseContract,
  automations: automationsContract,
  integrations: integrationsContract,
  mcpServers: mcpContract,
  channels: channelsContract,
  mandate: mandateContract,
  receipts: receiptsContract,
  health: healthContract,
  instanceAuth: instanceAuthContract,
  departments: departmentsContract,
  notifications: notificationsContract,
  operatorChannel: operatorChannelContract,
  webPush: webPushContract,
  autopilot: autopilotContract,
  initiative: initiativeContract,
  self: selfContract,
  selfKnowledge: selfKnowledgeContract,
  limits: limitsContract,
  tasks: tasksContract,
  taskRuns: taskRunsContract,
  system: systemContract,
  notes: notesContract,
  pins: pinsContract,
  connectedServices: connectedServicesContract,
  downloads: downloadsContract,
  downloadAccounts: downloadAccountsContract,
  downloadCollector: downloadCollectorContract,
  projectHealth: projectHealthContract,
  projectCi: projectCiContract,
  inventory: inventoryContract,
  proposals: proposalsContract,
  quickActions: quickActionsContract,
  marketplaces: marketplacesContract,
  todo: todoContract,
  roadmap: roadmapContract,
  inbox: inboxContract,
  activity: activityContract,
  activityView: activityViewContract,
  briefing: briefingContract,
  budget: budgetContract,
  chat: chatContract,
  files: filesContract,
  speech: speechContract,
  registries: registriesContract,
  aiProviders: aiProvidersContract,
});

export type AppContract = typeof appContract;
