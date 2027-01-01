import { describe, expect, it, vi } from "vitest";
import type {
  Agent,
  Automation,
  Command,
  Hook,
  McpServer,
  Skill,
  Workflow,
} from "@zibby/contracts";
import { RegistriesService } from "./registries.service";

function fakeStore<T>(items: T[]) {
  return { list: vi.fn().mockResolvedValue(items) } as unknown as {
    list: () => Promise<T[]>;
  };
}

function agent(overrides: Partial<Agent> & { department?: string }): Agent {
  const { department, ...rest } = overrides;
  return {
    id: "a",
    instructions: "do it",
    ...rest,
    ...(department ? { departments: [department] } : {}),
  };
}

describe("RegistriesService.getBindings", () => {
  it("binds mcp servers to the departments of agents whose tools/optionalTools grant them", async () => {
    const agents = {
      listActive: vi.fn().mockResolvedValue([
        agent({ id: "dev-1", department: "dev", tools: ["mcp__github__*"] }),
        agent({ id: "sec-1", department: "sec", optionalTools: ["github"] }),
        agent({ id: "qa-1", department: "qa", tools: ["Bash"] }),
        // No department — never contributes a binding.
        agent({ id: "unowned", tools: ["github"] }),
      ]),
    } as unknown as { listActive: () => Promise<Agent[]> };
    const servers: McpServer[] = [
      { id: "github", type: "http", enabled: true, hasCredentials: false },
    ];

    const service = new RegistriesService(
      agents as never,
      fakeStore<Skill>([]) as never,
      fakeStore<Hook>([]) as never,
      fakeStore<McpServer>(servers) as never,
      fakeStore<Command>([]) as never,
      fakeStore<Workflow>([]) as never,
      fakeStore<Automation>([]) as never,
    );

    const bindings = await service.getBindings();
    expect(bindings.mcp.github).toEqual(["dev", "sec"]);
  });

  it("binds skills/hooks/commands to every department with an active agent", async () => {
    const agents = {
      listActive: vi
        .fn()
        .mockResolvedValue([
          agent({ id: "dev-1", department: "dev" }),
          agent({ id: "qa-1", department: "qa" }),
        ]),
    } as unknown as { listActive: () => Promise<Agent[]> };
    const skills: Skill[] = [{ id: "code-review", instructions: "review" }];
    const hooks: Hook[] = [{ id: "notify", event: "Stop", command: "echo hi", enabled: true }];
    const commands: Command[] = [{ id: "orchestrate", instructions: "go", enabled: true }];

    const service = new RegistriesService(
      agents as never,
      fakeStore<Skill>(skills) as never,
      fakeStore<Hook>(hooks) as never,
      fakeStore<McpServer>([]) as never,
      fakeStore<Command>(commands) as never,
      fakeStore<Workflow>([]) as never,
      fakeStore<Automation>([]) as never,
    );

    const bindings = await service.getBindings();
    expect(bindings.skills["code-review"]).toEqual(["dev", "qa"]);
    expect(bindings.hooks.notify).toEqual(["dev", "qa"]);
    expect(bindings.commands.orchestrate).toEqual(["dev", "qa"]);
  });
});

describe("RegistriesService.getDepartmentUsage", () => {
  it("lists workflow-phase skills, granted MCP servers and targeting automations", async () => {
    const agents = {
      listActive: vi
        .fn()
        .mockResolvedValue([
          agent({ id: "dev-1", department: "dev", tools: ["mcp__github__*"] }),
          agent({ id: "dev-2", department: "dev", optionalTools: ["github"] }),
          agent({ id: "qa-1", department: "qa", tools: ["mcp__jira__*"] }),
        ]),
    } as unknown as { listActive: () => Promise<Agent[]> };
    const servers: McpServer[] = [
      { id: "github", type: "http", enabled: true, hasCredentials: false },
      { id: "jira", type: "http", enabled: true, hasCredentials: false },
    ];
    const workflows = [
      {
        id: "ship",
        department: "dev",
        phases: [
          { id: "build", agent: "dev-1", skills: ["tdd"] },
          { id: "check", agent: "qa-1", skills: ["tdd", "review"] },
          {
            id: "par",
            type: "parallel",
            branches: [
              { id: "b1", type: "agent", agent: "dev-2", skills: ["fanout"] },
              { id: "b2", workflow: "child" },
            ],
          },
        ],
      },
      { id: "other", department: "qa", phases: [{ id: "x", agent: "qa-1", skills: ["qa"] }] },
    ] as unknown as Workflow[];
    const automations = [
      { id: "a1", enabled: true, target: { type: "agent", agentId: "dev-1" } },
      {
        id: "a2",
        name: "Nightly",
        enabled: false,
        target: { type: "workflow", workflowId: "ship" },
      },
      {
        id: "a3",
        enabled: true,
        target: { type: "task", text: "go", target: { kind: "department", id: "dev" } },
      },
      { id: "a4", enabled: true, target: { type: "agent", agentId: "qa-1" } },
      { id: "a5", enabled: true, target: { type: "briefing" } },
    ] as unknown as Automation[];

    const service = new RegistriesService(
      agents as never,
      fakeStore<Skill>([]) as never,
      fakeStore<Hook>([]) as never,
      fakeStore<McpServer>(servers) as never,
      fakeStore<Command>([]) as never,
      fakeStore<Workflow>(workflows) as never,
      fakeStore<Automation>(automations) as never,
    );

    const usage = await service.getDepartmentUsage("dev");
    expect(usage.skills).toEqual([
      { id: "fanout", agentIds: ["dev-2"], workflowIds: ["ship"] },
      { id: "review", agentIds: ["qa-1"], workflowIds: ["ship"] },
      { id: "tdd", agentIds: ["dev-1", "qa-1"], workflowIds: ["ship"] },
    ]);
    expect(usage.mcp).toEqual([{ id: "github", agentIds: ["dev-1", "dev-2"], workflowIds: [] }]);
    expect(usage.automations).toEqual([
      { id: "a1", enabled: true, via: "agent", targetId: "dev-1" },
      { id: "a2", name: "Nightly", enabled: false, via: "workflow", targetId: "ship" },
      { id: "a3", enabled: true, via: "department", targetId: "dev" },
    ]);

    expect(await service.getDepartmentUsage("nope")).toEqual({
      skills: [],
      mcp: [],
      automations: [],
    });
  });
});
