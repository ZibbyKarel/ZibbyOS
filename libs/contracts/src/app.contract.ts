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
import { autonomyContract } from "./autonomy/autonomy.contract";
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
import { blackboardContract } from "./blackboard/blackboard.contract";
import { projectsContract } from "./projects/projects.contract";
import { reviewLearningContract } from "./review-learning/review-learning.contract";
import { roadmapContract } from "./roadmap/roadmap.contract";
import { inboxContract } from "./inbox/inbox.contract";
import { externalSkillsContract } from "./skills/external-skills.contract";
import { skillsContract } from "./skills/skills.contract";
import { speechContract } from "./speech/speech.contract";
import { systemContract } from "./system/system.contract";
import { aiEngineSwitchContract } from "./system/ai-engine-switch.contract";
import { recipesSyncContract } from "./system/recipes-sync.contract";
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
const appRoutes: AppContract = {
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
  autonomy: autonomyContract,
  initiative: initiativeContract,
  self: selfContract,
  selfKnowledge: selfKnowledgeContract,
  limits: limitsContract,
  tasks: tasksContract,
  taskRuns: taskRunsContract,
  system: systemContract,
  aiEngineSwitch: aiEngineSwitchContract,
  recipesSync: recipesSyncContract,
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
  blackboard: blackboardContract,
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
};

/**
 * Explicit type for the router. Without it, declaration emit has to serialize the
 * whole nested router inline and fails with TS7056 ("inferred type exceeds the
 * maximum length"). Each child is referenced by `typeof`, so consumers still get
 * the exact same, fully typed contract.
 */
export type AppContract = {
  agents: typeof agentsContract;
  agentRuns: typeof agentRunsContract;
  categories: typeof categoriesContract;
  skills: typeof skillsContract;
  externalSkills: typeof externalSkillsContract;
  skillCategories: typeof skillCategoriesContract;
  hooks: typeof hooksContract;
  commands: typeof commandsContract;
  projects: typeof projectsContract;
  projectCategories: typeof projectCategoriesContract;
  companies: typeof companiesContract;
  teams: typeof teamsContract;
  workflows: typeof workflowsContract;
  workflowRuns: typeof workflowRunsContract;
  goals: typeof goalsContract;
  loops: typeof loopsContract;
  approvals: typeof approvalsContract;
  artifacts: typeof artifactsContract;
  canvas: typeof canvasContract;
  reviewLearning: typeof reviewLearningContract;
  gates: typeof gatesContract;
  gateRules: typeof gateRulesContract;
  memory: typeof memoryContract;
  machine: typeof machineContract;
  monitors: typeof monitorsContract;
  rel: typeof releaseContract;
  automations: typeof automationsContract;
  integrations: typeof integrationsContract;
  mcpServers: typeof mcpContract;
  channels: typeof channelsContract;
  mandate: typeof mandateContract;
  receipts: typeof receiptsContract;
  health: typeof healthContract;
  instanceAuth: typeof instanceAuthContract;
  departments: typeof departmentsContract;
  notifications: typeof notificationsContract;
  operatorChannel: typeof operatorChannelContract;
  webPush: typeof webPushContract;
  autonomy: typeof autonomyContract;
  initiative: typeof initiativeContract;
  self: typeof selfContract;
  selfKnowledge: typeof selfKnowledgeContract;
  limits: typeof limitsContract;
  tasks: typeof tasksContract;
  taskRuns: typeof taskRunsContract;
  system: typeof systemContract;
  aiEngineSwitch: typeof aiEngineSwitchContract;
  recipesSync: typeof recipesSyncContract;
  notes: typeof notesContract;
  pins: typeof pinsContract;
  connectedServices: typeof connectedServicesContract;
  downloads: typeof downloadsContract;
  downloadAccounts: typeof downloadAccountsContract;
  downloadCollector: typeof downloadCollectorContract;
  projectHealth: typeof projectHealthContract;
  projectCi: typeof projectCiContract;
  inventory: typeof inventoryContract;
  proposals: typeof proposalsContract;
  quickActions: typeof quickActionsContract;
  marketplaces: typeof marketplacesContract;
  todo: typeof todoContract;
  blackboard: typeof blackboardContract;
  roadmap: typeof roadmapContract;
  inbox: typeof inboxContract;
  activity: typeof activityContract;
  activityView: typeof activityViewContract;
  briefing: typeof briefingContract;
  budget: typeof budgetContract;
  chat: typeof chatContract;
  files: typeof filesContract;
  speech: typeof speechContract;
  registries: typeof registriesContract;
  aiProviders: typeof aiProvidersContract;
};

export const appContract: AppContract = c.router(appRoutes);
