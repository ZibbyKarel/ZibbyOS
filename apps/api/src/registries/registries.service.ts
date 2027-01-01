import { Injectable } from "@nestjs/common";
import type {
  Agent,
  Automation,
  DepartmentId,
  DepartmentUsage,
  DepartmentUsageAutomation,
  DepartmentUsageRef,
  McpServer,
  RegistryBindings,
} from "@zibby/contracts";
import { AutomationsStorageService } from "../automations/automations.storage.service";
import { WorkflowsStorageService } from "../workflows/workflows.storage.service";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { CommandsStorageService } from "../commands/commands.storage.service";
import { HooksStorageService } from "../hooks/hooks.storage.service";
import { McpServersStorageService } from "../mcp/mcp.storage.service";
import { SkillsStorageService } from "../skills/skills.storage.service";

/** Does an agent's flat tool grant list reference this MCP server? */
function grantsMcpServer(tools: readonly string[] | undefined, serverId: string): boolean {
  if (!tools) return false;
  return tools.some(
    (t) => t === serverId || t === `mcp__${serverId}` || t.startsWith(`mcp__${serverId}__`),
  );
}

/** How an automation's target resolves to `departmentId`, or `null` when it doesn't. */
function automationVia(
  automation: Automation,
  departmentId: string,
  agentIds: ReadonlySet<string>,
  workflowIds: ReadonlySet<string>,
): Pick<DepartmentUsageAutomation, "via" | "targetId"> | null {
  const t = automation.target;
  if (t.type === "agent") {
    return agentIds.has(t.agentId) ? { via: "agent", targetId: t.agentId } : null;
  }
  if (t.type === "workflow") {
    return workflowIds.has(t.workflowId) ? { via: "workflow", targetId: t.workflowId } : null;
  }
  if (t.type !== "task" || !t.target) return null;
  const target = t.target;
  if (target.kind === "agent" && agentIds.has(target.id)) {
    return { via: "agent", targetId: target.id };
  }
  if (target.kind === "workflow" && workflowIds.has(target.id)) {
    return { via: "workflow", targetId: target.id };
  }
  if (target.kind === "department" && target.id === departmentId) {
    return { via: "department", targetId: target.id };
  }
  return null;
}

function sortedUnique(ids: Iterable<DepartmentId>): DepartmentId[] {
  return [...new Set(ids)].sort();
}

/**
 * Computes `/api/registries/bindings` (O-09) — see `registry-bindings.schema.ts`
 * for the derivation rule this implements: `mcp` bindings come from each active
 * agent's `tools`/`optionalTools` grants; `skills`/`hooks`/`commands` are
 * materialized into every run, so they bind to every department with at least
 * one active agent.
 */
@Injectable()
export class RegistriesService {
  constructor(
    private readonly agents: AgentsStorageService,
    private readonly skills: SkillsStorageService,
    private readonly hooks: HooksStorageService,
    private readonly mcpServers: McpServersStorageService,
    private readonly commands: CommandsStorageService,
    private readonly workflows: WorkflowsStorageService,
    private readonly automations: AutomationsStorageService,
  ) {}

  /**
   * `GET /api/departments/:id/usage` — see `DepartmentUsageSchema` for what each list
   * is read from. Pure read over the stored agents, workflows, MCP servers and
   * automations; an unknown id simply matches nothing.
   */
  async getDepartmentUsage(departmentId: string): Promise<DepartmentUsage> {
    const [agents, workflows, mcpServers, automations] = await Promise.all([
      this.agents.listActive(),
      this.workflows.list(),
      this.mcpServers.list(),
      this.automations.list(),
    ]);
    const ownAgents = agents.filter((a) => a.departments?.includes(departmentId));
    const ownAgentIds = new Set(ownAgents.map((a) => a.id));
    const ownWorkflows = workflows.filter((w) => w.department === departmentId);
    const ownWorkflowIds = new Set(ownWorkflows.map((w) => w.id));

    const skills = new Map<string, { agentIds: Set<string>; workflowIds: Set<string> }>();
    for (const workflow of ownWorkflows) {
      // A phase and each of its inline parallel branches are steps in their own right.
      const steps = workflow.phases.flatMap((p) => [p, ...(p.branches ?? [])]);
      for (const step of steps) {
        for (const skillId of step.skills ?? []) {
          const ref = skills.get(skillId) ?? { agentIds: new Set(), workflowIds: new Set() };
          if (step.agent) ref.agentIds.add(step.agent);
          ref.workflowIds.add(workflow.id);
          skills.set(skillId, ref);
        }
      }
    }

    const mcp: DepartmentUsageRef[] = [];
    for (const server of mcpServers as McpServer[]) {
      const agentIds = ownAgents
        .filter(
          (a) => grantsMcpServer(a.tools, server.id) || grantsMcpServer(a.optionalTools, server.id),
        )
        .map((a) => a.id)
        .sort();
      if (agentIds.length > 0) mcp.push({ id: server.id, agentIds, workflowIds: [] });
    }

    return {
      skills: [...skills]
        .map(([id, ref]) => ({
          id,
          agentIds: [...ref.agentIds].sort(),
          workflowIds: [...ref.workflowIds].sort(),
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      mcp,
      automations: automations.flatMap((a) => {
        const via = automationVia(a, departmentId, ownAgentIds, ownWorkflowIds);
        return via
          ? [{ id: a.id, ...(a.name ? { name: a.name } : {}), enabled: a.enabled, ...via }]
          : [];
      }),
    };
  }

  async getBindings(): Promise<RegistryBindings> {
    const [agents, skills, hooks, mcpServers, commands] = await Promise.all([
      this.agents.listActive(),
      this.skills.list(),
      this.hooks.list(),
      this.mcpServers.list(),
      this.commands.list(),
    ]);

    const staffedDepartments = sortedUnique(
      agents.flatMap((a): DepartmentId[] => a.departments ?? []),
    );

    const mcp: Record<string, DepartmentId[]> = {};
    for (const server of mcpServers as McpServer[]) {
      mcp[server.id] = sortedUnique(
        agents.flatMap((a: Agent): DepartmentId[] =>
          grantsMcpServer(a.tools, server.id) || grantsMcpServer(a.optionalTools, server.id)
            ? (a.departments ?? [])
            : [],
        ),
      );
    }

    const skillsBindings: Record<string, DepartmentId[]> = {};
    for (const skill of skills) skillsBindings[skill.id] = staffedDepartments;

    const hooksBindings: Record<string, DepartmentId[]> = {};
    for (const hook of hooks) hooksBindings[hook.id] = staffedDepartments;

    const commandsBindings: Record<string, DepartmentId[]> = {};
    for (const command of commands) commandsBindings[command.id] = staffedDepartments;

    return { skills: skillsBindings, mcp, hooks: hooksBindings, commands: commandsBindings };
  }
}
