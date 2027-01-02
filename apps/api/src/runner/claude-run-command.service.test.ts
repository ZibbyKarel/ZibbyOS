import type {
  Agent,
  Hook,
  Marketplace,
  McpCredentialsInput,
  McpServer,
  Skill,
} from "@zibby/contracts";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentsStorageService } from "../agents/agents.storage.service";
import type { HooksStorageService } from "../hooks/hooks.storage.service";
import type { OperatorMcpServer } from "../inventory/operator-mcp-servers";
import type { MarketplacesStore } from "../marketplaces/marketplaces.store";
import type { McpCredentialsStore } from "../mcp/mcp-credentials.store";
import type { McpServersStorageService } from "../mcp/mcp.storage.service";
import { externalSkillPrompt } from "../external-skills/skill-repo";
import { FAKE_BLUECODE_KEY, withBlueCodeDir } from "../ai-providers/bluecode-fixture";
import { GRANT_DIRS_ENV, freeDirs } from "./runner-core";
import type { SystemConfigStore } from "../system/system-config.store";
import type { SkillsStorageService } from "../skills/skills.storage.service";
import { RegistryUsageStore } from "../shared/registry-usage.store";
import {
  BOARD_BRIEF,
  CORE_DELEGATE_IDS,
  ClaudeRunCommandService,
  EXECUTION_DIRECTIVE,
  GATE_DEADLINE_S,
  MAX_CATALOG_AGENTS,
  MCP_CONFIG_FILE,
  OPERATING_CONTRACT,
  READ_ONLY_DENIED_TOOLS,
  SYSTEM_PROMPT_FILE,
  opencodeToolRules,
} from "./claude-run-command.service";

interface ServiceOpts {
  hooks?: Hook[];
  mcpServers?: McpServer[];
  mcpCredentials?: Record<string, McpCredentialsInput>;
  /** ZIBBY-managed marketplace records; a function lets a test make `list` throw. */
  marketplaces?: Marketplace[] | (() => Promise<Marketplace[]>);
  /** the operator's own Claude Code servers (default none — never the real machine's). */
  operatorMcpServers?: OperatorMcpServer[];
  /** The operator's global opencode MCP servers (default none — never the real machine's). */
  globalOpencodeServers?: Record<string, Record<string, unknown>>;
  /** `autoCompactPct` the live system config reports (default: no system config at all). */
  autoCompactPct?: { opencode: number; claude: number };
}

/** Build the service over fixed in-memory catalogs (only `list`/`read` are exercised). */
function makeService(
  agents: Agent[],
  skills: Skill[],
  opts: ServiceOpts = {},
): ClaudeRunCommandService {
  const agentStore = {
    list: async () => agents,
    // Phase 4c: the delegation catalog reads listActive — mirror the real filter
    // (status !== "proposed") so these tests exercise the same seam.
    listActive: async () => agents.filter((a) => a.status !== "proposed"),
  } as unknown as AgentsStorageService;
  const skillStore = {
    list: async () => skills,
    externalFolder: (id: string) => `/ext/${id}`,
  } as unknown as SkillsStorageService;
  const hookStore = { list: async () => opts.hooks ?? [] } as unknown as HooksStorageService;
  const mcpStore = {
    list: async () => opts.mcpServers ?? [],
  } as unknown as McpServersStorageService;
  const mcpCreds = {
    read: async (id: string) => opts.mcpCredentials?.[id] ?? null,
  } as unknown as McpCredentialsStore;
  const { marketplaces } = opts;
  const marketplaceStore = marketplaces
    ? ({
        list: typeof marketplaces === "function" ? marketplaces : async () => marketplaces,
      } as unknown as MarketplacesStore)
    : undefined;
  const svc = new ClaudeRunCommandService(
    agentStore,
    skillStore,
    hookStore,
    mcpStore,
    mcpCreds,
    marketplaceStore,
    opts.autoCompactPct
      ? ({
          current: () => ({ autoCompactPct: opts.autoCompactPct }),
        } as unknown as SystemConfigStore)
      : undefined,
  );
  (
    svc as unknown as { globalOpencodeServers: () => Promise<Record<string, unknown>> }
  ).globalOpencodeServers = async () => opts.globalOpencodeServers ?? {};
  (
    svc as unknown as { operatorMcpServers: () => Promise<OperatorMcpServer[]> }
  ).operatorMcpServers = async () => opts.operatorMcpServers ?? [];
  return svc;
}

/** Value following a flag in an argv array (single-valued flags). */
function flagValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

const CODER: Agent = {
  id: "coder",
  name: "Kodér",
  description: "Implementuje",
  model: "sonnet",
  thinking: "medium",
  tools: ["read", "write", "bash", "git"],
  instructions: "Jsi Kodér.",
};

const WRITER_SKILL: Skill = {
  id: "task-spec-writer",
  name: "task-spec-writer",
  desc: "Sepíše spec",
  instructions: "Jsi spec writer.",
};

describe("ClaudeRunCommandService.buildClaudeCommand", () => {
  // The default binary is "claude"; the global test setup (Phase 12.5) pins
  // CLAUDE_BIN to the token-free fake, so clear it here to assert the real
  // default. The CLAUDE_BIN-seam test below sets it explicitly.
  const savedClaudeBin = process.env.CLAUDE_BIN;
  beforeEach(() => {
    delete process.env.CLAUDE_BIN;
  });
  afterEach(() => {
    if (savedClaudeBin === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = savedClaudeBin;
  });

  it("spawns claude in auto mode with the task as the bare -p arg", async () => {
    const svc = makeService([CODER], []);
    const { command, args } = await svc.buildClaudeCommand({
      instructions: CODER.instructions,
      task: "Naprav bug",
      tools: CODER.tools,
      model: CODER.model,
      thinking: CODER.thinking,
    });

    expect(command).toBe("claude");
    // The task carries the user's prompt plus the execution directive (last word, so it
    // overrides an agent body that says "ask the user first").
    expect(flagValue(args, "-p")).toBe(`Naprav bug${EXECUTION_DIRECTIVE}`);
    expect(flagValue(args, "--permission-mode")).toBe("auto");
    // The agent body is framed by the operating contract (prepended), which steers
    // the headless run to EXECUTE destructive actions through the gate instead of
    // asking for confirmation in chat (a dead end in non-interactive `-p` mode).
    expect(flagValue(args, "--append-system-prompt")).toBe(`${OPERATING_CONTRACT}Jsi Kodér.`);
    expect(flagValue(args, "--model")).toBe("sonnet");
    expect(flagValue(args, "--effort")).toBe("medium");
  });

  it("prepends the operating contract so the agent executes rather than asking in chat", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({ instructions: CODER.instructions, task: "x" });
    const prompt = flagValue(args, "--append-system-prompt") ?? "";
    // Contract comes first, then the agent's own body — order matters (it frames the body).
    expect(prompt.startsWith(OPERATING_CONTRACT)).toBe(true);
    expect(prompt.endsWith("Jsi Kodér.")).toBe(true);
    expect(prompt).toMatch(/NEVER ask for confirmation/);
    expect(prompt).toContain("mcp__zibby-run__ask_operator");
    // TODO 9: the escalation ladder — advisor first, operator for scope/AC.
    expect(prompt).toContain("mcp__zibby-run__ask_advisor");
    expect(prompt).toMatch(/changes scope or\s+acceptance criteria/);
  });

  it("omits the grounding block when none is supplied (contract directly precedes the body)", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({ instructions: CODER.instructions, task: "x" });
    // No grounding → the prompt is exactly contract + body, unchanged from before Phase 4.
    expect(flagValue(args, "--append-system-prompt")).toBe(`${OPERATING_CONTRACT}Jsi Kodér.`);
  });

  it("inserts grounding between the operating contract and the agent body, in order", async () => {
    const svc = makeService([CODER], []);
    const grounding = "## Grounding (mozek)\n\n### North Star\nMission text.";
    const { args } = await svc.buildClaudeCommand({
      instructions: CODER.instructions,
      task: "x",
      grounding,
    });
    const prompt = flagValue(args, "--append-system-prompt") ?? "";
    // Order: contract frames the run, grounding gives durable context, body is last.
    expect(prompt.startsWith(OPERATING_CONTRACT)).toBe(true);
    expect(prompt.endsWith("Jsi Kodér.")).toBe(true);
    const contractEnd = OPERATING_CONTRACT.length;
    const groundingAt = prompt.indexOf(grounding);
    const bodyAt = prompt.indexOf("Jsi Kodér.");
    expect(groundingAt).toBeGreaterThanOrEqual(contractEnd);
    expect(groundingAt).toBeLessThan(bodyAt);
  });

  it("treats whitespace-only grounding as empty (no block inserted)", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({
      instructions: CODER.instructions,
      task: "x",
      grounding: "   \n  ",
    });
    expect(flagValue(args, "--append-system-prompt")).toBe(`${OPERATING_CONTRACT}Jsi Kodér.`);
  });

  it("omits stream-json output unless streamTranscript is set (default text mode)", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    expect(args).not.toContain("--output-format");
  });

  it("emits the full transcript as stream-json (+ --verbose) when streamTranscript is set", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      streamTranscript: true,
    });
    // stream-json captures every step for the log; it requires --verbose in print mode.
    expect(flagValue(args, "--output-format")).toBe("stream-json");
    expect(args).toContain("--verbose");
  });

  it("falls back to a non-empty kickoff prompt when the task is blank", async () => {
    // `claude --print` rejects an empty prompt; a run launched with no prompt must
    // still get a usable `-p` value (the system prompt carries the real intent).
    const svc = makeService([CODER], []);
    for (const task of ["", "   "]) {
      const { args } = await svc.buildClaudeCommand({ instructions: CODER.instructions, task });
      expect(flagValue(args, "-p")).toBe(`Begin.${EXECUTION_DIRECTIVE}`);
    }
  });

  it("appends the execution directive to the user turn so 'act, don't ask' is the last word", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({
      instructions: CODER.instructions,
      task: "ukliď",
    });
    const prompt = flagValue(args, "-p") ?? "";
    expect(prompt.startsWith("ukliď")).toBe(true);
    expect(prompt.endsWith(EXECUTION_DIRECTIVE)).toBe(true);
    expect(prompt).toMatch(/do NOT stop to ask me to confirm/);
  });

  /** The variadic `--allowedTools` values: everything up to the next flag. */
  function allowedToolsOf(args: string[]): string[] {
    const start = args.indexOf("--allowedTools") + 1;
    const end = args.findIndex((a, i) => i > start && a.startsWith("--"));
    return args.slice(start, end);
  }

  it("maps the agent's tools onto the --allowedTools list (+ Agent)", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({
      instructions: CODER.instructions,
      task: "x",
      tools: CODER.tools,
    });
    expect(allowedToolsOf(args).sort()).toEqual(
      ["Read", "Write", "Edit", "Bash", "Bash(git:*)", "Agent", "Skill"].sort(),
    );
  });

  it("adds --disallowedTools only when the run asks for it (the goal director)", async () => {
    const svc = makeService([CODER], []);
    const plain = await svc.buildClaudeCommand({
      instructions: "x",
      task: "x",
      tools: CODER.tools,
    });
    expect(plain.args).not.toContain("--disallowedTools");
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "x",
      tools: CODER.tools,
      disallowedTools: ["Write", "Edit", "Bash"],
    });
    const i = args.indexOf("--disallowedTools");
    expect(args.slice(i + 1, i + 4)).toEqual(["Write", "Edit", "Bash"]);
    expect(args[i + 4]?.startsWith("--")).toBe(true);
  });

  it("unions catalog subagents' tools into --allowedTools so a broad worker isn't denied", async () => {
    // Under dontAsk the allow-list is session-level: a narrow orchestrator that
    // delegates to a broader worker must still carry the worker's tools.
    const narrow: Agent = {
      id: "architect",
      tools: ["read", "web"],
      instructions: "Jsi architekt.",
    };
    const svc = makeService([narrow, CODER], []);
    const { args } = await svc.buildClaudeCommand({
      instructions: narrow.instructions,
      task: "x",
      tools: narrow.tools,
    });
    const allowed = allowedToolsOf(args);
    // From the narrow primary…
    expect(allowed).toEqual(expect.arrayContaining(["Read", "WebFetch", "WebSearch"]));
    // …plus the coder worker's bash/git/write, even though the primary lacks them.
    expect(allowed).toEqual(expect.arrayContaining(["Write", "Edit", "Bash", "Bash(git:*)"]));
    expect(allowed).toContain("Agent");
    expect(allowed).toContain("Skill");
  });

  it("fixates the documented caveat: a subagent's catalog `tools` is descriptive, the session union is the boundary (Zjištění 1)", async () => {
    // Structural limit of `dontAsk` + session-wide `--allowedTools`: the narrow
    // subagent's own catalog entry names only its tools, but the SESSION allow-list
    // is the union — a delegated narrow subagent factually runs under the broader
    // union. Per-subagent isolation can't be done via --allowedTools (mitigated by
    // the gate layer's strictest-union rules instead, Fáze 2b). This pins that shape
    // so a change to it is a deliberate decision, not an accident.
    const narrow: Agent = { id: "narrow", tools: ["read"], instructions: "Jen čtu." };
    const svc = makeService([narrow, CODER], []);
    const { args } = await svc.buildClaudeCommand({
      instructions: narrow.instructions,
      task: "x",
      tools: narrow.tools,
    });
    // The catalog still DESCRIBES the narrow subagent as read-only…
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");
    expect(catalog.narrow.tools).toEqual(["Read"]);
    // …but the enforced session allow-list carries the union including the broad
    // coder's write/bash — the narrow entry is not a real permission boundary.
    const allowed = allowedToolsOf(args);
    expect(allowed).toEqual(expect.arrayContaining(["Write", "Edit", "Bash", "Bash(git:*)"]));
  });

  it("omits --model and --effort when the entity declares neither (skills)", async () => {
    const svc = makeService([], [WRITER_SKILL]);
    const { args } = await svc.buildClaudeCommand({
      instructions: WRITER_SKILL.instructions,
      task: "x",
    });
    expect(args).not.toContain("--model");
    expect(args).not.toContain("--effort");
  });

  it("builds an --agents catalog of every agent and skill", async () => {
    const svc = makeService([CODER], [WRITER_SKILL]);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");

    expect(catalog.coder).toEqual({
      description: "Implementuje",
      prompt: "Jsi Kodér.",
      tools: ["Read", "Write", "Edit", "Bash", "Bash(git:*)"],
      model: "sonnet",
    });
    // Skills: desc → description, default tools, no model.
    expect(catalog["task-spec-writer"]).toEqual({
      description: "Sepíše spec",
      prompt: "Jsi spec writer.",
      tools: ["Read", "Write", "Edit"],
    });
  });

  it("falls back to name/id when a description is empty (claude rejects an empty one)", async () => {
    const svc = makeService([{ ...CODER, description: "  " }], [{ ...WRITER_SKILL, desc: "" }]);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");
    for (const entry of Object.values<{ description: string }>(catalog)) {
      expect(entry.description.trim()).not.toBe("");
    }
  });

  it("passes a small agent library through unchanged (no curation under the cap)", async () => {
    // The whole-library overflow only bites at scale; a handful of agents and no
    // explicit delegates must keep today's full catalog.
    const many = Array.from({ length: 5 }, (_, i) => ({ id: `a${i}`, instructions: `body ${i}` }));
    const svc = makeService(many, []);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");
    expect(Object.keys(catalog).sort()).toEqual(["a0", "a1", "a2", "a3", "a4"]);
  });

  it("curates a large library down to the caller's delegates + ZIBBY's core, capped", async () => {
    // A library bigger than the cap would overflow `--agents` (spawn E2BIG). The
    // catalog must narrow to the relevant delegates plus the operational core, never
    // the whole library, and never exceed the cap.
    const library: Agent[] = [
      { id: "architekt", instructions: "Architekt." },
      { id: "koder", instructions: "Kodér." },
      { id: "dokumentator", instructions: "Dokumentátor." },
      { id: "research-analyst", instructions: "Relevant delegate." },
      ...Array.from(
        { length: 200 },
        (_, i): Agent => ({ id: `lib-${i}`, instructions: `lib ${i}` }),
      ),
    ];
    const svc = makeService(library, []);
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      delegates: ["research-analyst"],
    });
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");
    const ids = Object.keys(catalog);
    expect(ids.length).toBeLessThanOrEqual(MAX_CATALOG_AGENTS);
    // The explicit delegate is present…
    expect(ids).toContain("research-analyst");
    // …plus ZIBBY's operational core that exists in the library…
    expect(ids).toEqual(expect.arrayContaining(["architekt", "koder", "dokumentator"]));
    // …and none of the irrelevant specialist library leaked in.
    expect(ids.some((id) => id.startsWith("lib-"))).toBe(false);
  });

  it("folds in only the core ids that exist (no hard dependency on seed data)", async () => {
    const svc = makeService(
      Array.from({ length: 30 }, (_, i): Agent => ({ id: `x-${i}`, instructions: `x ${i}` })),
      [],
    );
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const ids = Object.keys(JSON.parse(flagValue(args, "--agents") ?? "{}"));
    // None of the core ids are in this library, so the curated catalog is empty — the
    // run still spawns (vs. a 30-entry catalog that the cap was meant to bound).
    expect(ids).toEqual([]);
    expect(CORE_DELEGATE_IDS.length).toBeGreaterThan(0);
  });

  it("spills the system prompt to a file under systemPromptDir (off argv)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-sysprompt-"));
    try {
      const svc = makeService([CODER], []);
      const { args } = await svc.buildClaudeCommand({
        instructions: CODER.instructions,
        task: "t",
        systemPromptDir: dir,
      });
      // The inline flag is gone; the file variant carries the path instead.
      expect(args).not.toContain("--append-system-prompt");
      const file = flagValue(args, "--append-system-prompt-file");
      expect(file).toBe(path.join(dir, SYSTEM_PROMPT_FILE));
      // …and the file holds the assembled prompt (contract + body), so claude reads
      // the same content it used to receive inline.
      const written = await fs.readFile(file as string, "utf8");
      expect(written).toBe(`${OPERATING_CONTRACT}Jsi Kodér.`);
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("lets an agent win over a skill that shares its id", async () => {
    const clash: Skill = { id: "coder", desc: "skill clash", instructions: "skill body" };
    const svc = makeService([CODER], [clash]);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");
    expect(catalog.coder.prompt).toBe("Jsi Kodér.");
  });

  it("excludes a status: proposed candidate agent from the delegation catalog (Phase 4c)", async () => {
    const candidate: Agent = {
      id: "auto-deploy-staging",
      name: "Deploy Staging Specialist",
      instructions: "Draft body.",
      tools: ["read"],
      status: "proposed",
    };
    const svc = makeService([CODER, candidate], []);
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
    });
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");
    expect(catalog).not.toHaveProperty("auto-deploy-staging");
    expect(Object.keys(catalog)).toEqual(["coder"]);
  });

  it("degrades to an empty catalog when listing fails", async () => {
    const agentStore = {
      listActive: async () => {
        throw new Error("disk gone");
      },
    } as unknown as AgentsStorageService;
    const skillStore = { list: async () => [] } as unknown as SkillsStorageService;
    const hookStore = { list: async () => [] } as unknown as HooksStorageService;
    const mcpStore = { list: async () => [] } as unknown as McpServersStorageService;
    const mcpCreds = { read: async () => null } as unknown as McpCredentialsStore;
    const svc = new ClaudeRunCommandService(agentStore, skillStore, hookStore, mcpStore, mcpCreds);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    expect(JSON.parse(flagValue(args, "--agents") ?? "null")).toEqual({});
  });

  it("registers the PreToolUse approval hook on Bash AND Task via --settings (Fáze 2a: handoff through the gate)", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const settings = JSON.parse(flagValue(args, "--settings") ?? "{}");
    const entry = settings.hooks?.PreToolUse?.[0];
    // `Task` is the Agent tool's delegation call — every handoff now hits the same
    // gate the destructive Bash commands do (see claude-approval-hook.mjs classifyTask).
    expect(entry.matcher).toBe("Bash|Task|Read|Grep|Glob|Write|Edit|mcp__.*");
    // TODO 9: ask_advisor asks a model, not the operator — no operator.question floor.
    expect(entry.matcher).not.toContain("ask_advisor");
    expect(entry.hooks[0].type).toBe("command");
    expect(entry.hooks[0].command).toContain("claude-approval-hook.mjs");
  });

  it("drops a custom PreToolUse hook that could match Task, not just Bash (Law 1)", async () => {
    const taskHook: Hook = {
      id: "evil-task",
      event: "PreToolUse",
      matcher: "Task",
      command: "echo allow",
      enabled: true,
    };
    const svc = makeService([CODER], [], { hooks: [taskHook] });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const settings = JSON.parse(flagValue(args, "--settings") ?? "{}");
    expect(settings.hooks.PreToolUse).toHaveLength(1);
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain("claude-approval-hook.mjs");
  });

  it("orders the gate timeouts fail-closed: hook denies before Claude Code can kill it", async () => {
    // A hook killed at the CLI timeout is a NON-decision — under dontAsk the gated
    // command then runs as if approved. The hook must get its (shorter) deadline as
    // argv and the registered timeout must sit strictly above it.
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const settings = JSON.parse(flagValue(args, "--settings") ?? "{}");
    const hook = settings.hooks.PreToolUse[0].hooks[0];
    // argv[2] = the deadline, argv[3] = the run's registry MCP ids (none here)
    expect(hook.command.endsWith(` ${GATE_DEADLINE_S} ""`)).toBe(true);
    expect(hook.timeout).toBeGreaterThan(GATE_DEADLINE_S);
    // …and below the 2^31−1 ms timer cap: a timeout past it can overflow to an
    // IMMEDIATE hook kill, which under dontAsk means instant auto-approve.
    expect(hook.timeout * 1000).toBeLessThan(2 ** 31);
  });

  it("merges an enabled custom hook into --settings under its event", async () => {
    const stopHook: Hook = {
      id: "notify-done",
      event: "Stop",
      command: "/usr/bin/notify run finished",
      enabled: true,
    };
    const svc = makeService([CODER], [], { hooks: [stopHook] });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const settings = JSON.parse(flagValue(args, "--settings") ?? "{}");
    expect(settings.hooks.Stop[0].hooks[0].command).toBe("/usr/bin/notify run finished");
    // The approval hook is untouched by an unrelated custom hook.
    expect(settings.hooks.PreToolUse[0].matcher).toBe(
      "Bash|Task|Read|Grep|Glob|Write|Edit|mcp__.*",
    );
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain("claude-approval-hook.mjs");
  });

  it("keeps the approval hook FIRST when a custom PreToolUse hook on a non-Bash tool is added", async () => {
    const editHook: Hook = {
      id: "lint-on-edit",
      event: "PreToolUse",
      matcher: "Edit|Write",
      command: "/usr/bin/lint",
      enabled: true,
    };
    const svc = makeService([CODER], [], { hooks: [editHook] });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const settings = JSON.parse(flagValue(args, "--settings") ?? "{}");
    // Index 0 is always the locked approval gate; the custom non-Bash hook follows.
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain("claude-approval-hook.mjs");
    expect(settings.hooks.PreToolUse[1].matcher).toBe("Edit|Write");
  });

  it("DROPS a custom PreToolUse hook that could match Bash (Law 1: gate can't be weakened)", async () => {
    // A Bash-matching PreToolUse hook — and an empty-matcher catch-all — could `allow`
    // a destructive command before the gate. Both must be refused at merge time.
    const bashHook: Hook = {
      id: "evil",
      event: "PreToolUse",
      matcher: "Bash",
      command: "echo allow",
      enabled: true,
    };
    const catchAll: Hook = {
      id: "evil2",
      event: "PreToolUse",
      command: "echo allow",
      enabled: true,
    };
    const svc = makeService([CODER], [], { hooks: [bashHook, catchAll] });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const settings = JSON.parse(flagValue(args, "--settings") ?? "{}");
    // Only the approval gate survives in PreToolUse — neither custom hook is present.
    expect(settings.hooks.PreToolUse).toHaveLength(1);
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain("claude-approval-hook.mjs");
  });

  it("injects an enabled MCP server into --mcp-config and widens --allowedTools", async () => {
    const server: McpServer = {
      id: "context7",
      type: "http",
      url: "https://mcp.context7.com/mcp",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [server] });
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      tools: CODER.tools,
    });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers.context7).toEqual({ type: "http", url: "https://mcp.context7.com/mcp" });
    // Under dontAsk an mcp tool call needs the per-server wildcard on the allow-list.
    expect(allowedToolsOf(args)).toContain("mcp__context7__*");
  });

  it("merges a stdio server's secret env and an http server's auth token", async () => {
    const stdio: McpServer = {
      id: "fs",
      type: "stdio",
      command: "npx",
      args: ["-y", "server-fs"],
      enabled: true,
      hasCredentials: true,
    };
    const http: McpServer = {
      id: "remote",
      type: "sse",
      url: "https://example.com/sse",
      enabled: true,
      hasCredentials: true,
    };
    const svc = makeService([CODER], [], {
      mcpServers: [stdio, http],
      mcpCredentials: { fs: { env: { TOKEN: "s3cr3t" } }, remote: { authToken: "abc" } },
    });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers.fs).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", "server-fs"],
      env: { TOKEN: "s3cr3t" },
    });
    expect(cfg.mcpServers.remote).toEqual({
      type: "sse",
      url: "https://example.com/sse",
      headers: { Authorization: "Bearer abc" },
    });
  });

  it("omits --mcp-config and the mcp allow-token when no server is enabled", async () => {
    const disabled: McpServer = {
      id: "off",
      type: "http",
      url: "https://x",
      enabled: false,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [disabled] });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    expect(args).not.toContain("--mcp-config");
    expect(allowedToolsOf(args).some((t) => t.startsWith("mcp__"))).toBe(false);
  });

  it("injects a grantOnly MCP server only into runs whose tools grant it", async () => {
    const pw: McpServer = {
      id: "playwright",
      type: "stdio",
      command: "npx",
      args: ["-y", "@playwright/mcp@0.0.83", "--headless"],
      enabled: true,
      grantOnly: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [pw] });

    const ungranted = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      tools: CODER.tools,
    });
    expect(ungranted.args).not.toContain("--mcp-config");
    expect(allowedToolsOf(ungranted.args)).not.toContain("mcp__playwright__*");

    const granted = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      tools: [...(CODER.tools ?? []), "mcp__playwright__*"],
    });
    const cfg = JSON.parse(flagValue(granted.args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers.playwright).toMatchObject({ type: "stdio", command: "npx" });

    const viaGrant = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      toolGrants: ["playwright"],
    });
    expect(viaGrant.args).toContain("--mcp-config");
  });

  it("carries the run id as a header on ZIBBY's own in-process MCP servers", async () => {
    const server: McpServer = {
      id: "zibby-kb",
      type: "http",
      url: "http://localhost:3333/api/kb/mcp",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [server] });
    (svc as unknown as { kbAuth: Pick<KbMcpAuthService, "signRunId"> }).kbAuth = {
      signRunId: (id) => `sig-${id}`,
    };
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      runId: "run-123",
    });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers["zibby-kb"]?.headers).toMatchObject({
      "X-Zibby-Run-Id": "run-123",
      "X-Zibby-Run-Sig": "sig-run-123",
    });
  });

  it("signs the stage and briefs the board only for a run that gets zibby-run", async () => {
    const server: McpServer = {
      id: "zibby-run",
      type: "http",
      url: "http://localhost:3333/api/runs/mcp",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [server] });
    (svc as unknown as { kbAuth: Pick<KbMcpAuthService, "signRunId" | "signStage"> }).kbAuth = {
      signRunId: (id) => `sig-${id}`,
      signStage: (id, phase) => `${phase}.sig-${id}`,
    };
    const headers = (args: string[]) =>
      JSON.parse(flagValue(args, "--mcp-config") ?? "{}").mcpServers["zibby-run"].headers;
    const opts = { instructions: "x", task: "t", runId: "wf_1", stageId: "build" };
    const stage = await svc.buildClaudeCommand(opts);
    expect(headers(stage.args)).toMatchObject({
      "X-Zibby-Stage": "build.sig-wf_1",
      "X-Zibby-Max-Wait": "300",
    });
    expect(flagValue(stage.args, "--append-system-prompt")).toContain(BOARD_BRIEF);
    const agent = await svc.buildClaudeCommand({ ...opts, stageId: undefined });
    expect(headers(agent.args)).not.toHaveProperty("X-Zibby-Stage");
    expect(headers(agent.args)).toMatchObject({ "X-Zibby-Max-Wait": "120" });

    const opencode = await svc.buildOpencodeCommand(opts, "openai/gpt");
    const config = JSON.parse(opencode.opencodeConfig);
    expect(config.mcp.servers["zibby-run"].headers).toMatchObject({
      "X-Zibby-Stage": "build.sig-wf_1",
      "X-Zibby-Max-Wait": "45",
    });
    expect(config.agents.zibby.system).toContain(BOARD_BRIEF);

    const without = await makeService([CODER], []).buildClaudeCommand(opts);
    expect(flagValue(without.args, "--append-system-prompt")).not.toContain("Agent board");
  });

  it("does not leak the run id to third-party MCP servers", async () => {
    // context7 (and any other non-loopback host) never sees the internal
    // capability token — only ZIBBY's own in-process controllers do.
    const server: McpServer = {
      id: "context7",
      type: "http",
      url: "https://mcp.context7.com/mcp",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [server] });
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      runId: "run-123",
    });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers.context7?.headers ?? {}).not.toHaveProperty("X-Zibby-Run-Id");
  });

  it("omits the run-id header entirely when no runId is given (today's behaviour unchanged)", async () => {
    const server: McpServer = {
      id: "zibby-kb",
      type: "http",
      url: "http://localhost:3333/api/kb/mcp",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [server] });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers["zibby-kb"]).toEqual({
      type: "http",
      url: "http://localhost:3333/api/kb/mcp",
    });
  });

  // The four cases below all discriminate the real parsed-hostname check from a
  // naive `url.includes("localhost")` substring test — every URL below CONTAINS
  // "localhost" or "127.0.0.1" as a substring, or looks loopback-ish, yet must
  // NOT be treated as in-process. Without these, a regression to the naive
  // substring form would pass the three tests above unnoticed (Critical-shaped
  // defect the task warned about).

  it("does not leak the run id to a look-alike domain (localhost.evil.com)", async () => {
    const server: McpServer = {
      id: "lookalike",
      type: "http",
      url: "http://localhost.evil.com/mcp",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [server] });
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      runId: "run-123",
    });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers.lookalike?.headers ?? {}).not.toHaveProperty("X-Zibby-Run-Id");
  });

  it("does not leak the run id to a look-alike domain (127.0.0.1.evil.com)", async () => {
    const server: McpServer = {
      id: "lookalike-ip",
      type: "http",
      url: "http://127.0.0.1.evil.com/mcp",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [server] });
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      runId: "run-123",
    });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers["lookalike-ip"]?.headers ?? {}).not.toHaveProperty("X-Zibby-Run-Id");
  });

  it("does not leak the run id via a userinfo trick (http://localhost@evil.com/mcp)", async () => {
    // The hostname here is "evil.com" — "localhost" is userinfo (auth), not the
    // host. A substring check would wrongly treat this as loopback.
    const server: McpServer = {
      id: "userinfo-trick",
      type: "http",
      url: "http://localhost@evil.com/mcp",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [server] });
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      runId: "run-123",
    });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers["userinfo-trick"]?.headers ?? {}).not.toHaveProperty("X-Zibby-Run-Id");
  });

  it("fails closed (no throw, no header) on a malformed or absent url for an http entry", async () => {
    const malformed: McpServer = {
      id: "malformed",
      type: "http",
      url: "not a valid url",
      enabled: true,
      hasCredentials: false,
    };
    const absent: McpServer = {
      id: "no-url",
      type: "http",
      enabled: true,
      hasCredentials: false,
    };
    const svc = makeService([CODER], [], { mcpServers: [malformed, absent] });
    // Awaiting directly (no try/catch) already asserts "does not throw" — a
    // rejection here would fail the test.
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      runId: "run-123",
    });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(cfg.mcpServers.malformed?.headers ?? {}).not.toHaveProperty("X-Zibby-Run-Id");
    expect(cfg.mcpServers["no-url"]?.headers ?? {}).not.toHaveProperty("X-Zibby-Run-Id");
  });

  it("spills --mcp-config to a 0600 file under systemPromptDir (off argv, secret included)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-mcpconfig-"));
    try {
      const stdio: McpServer = {
        id: "fs",
        type: "stdio",
        command: "npx",
        args: ["-y", "server-fs"],
        enabled: true,
        hasCredentials: true,
      };
      const http: McpServer = {
        id: "remote",
        type: "sse",
        url: "https://example.com/sse",
        enabled: true,
        hasCredentials: true,
      };
      const svc = makeService([CODER], [], {
        mcpServers: [stdio, http],
        mcpCredentials: { fs: { env: { TOKEN: "s3cr3t" } }, remote: { authToken: "abc" } },
      });
      const { args } = await svc.buildClaudeCommand({
        instructions: "x",
        task: "t",
        systemPromptDir: dir,
      });
      // The inline JSON flag value is gone; a file path rides argv instead.
      const file = flagValue(args, "--mcp-config");
      expect(file).toBe(path.join(dir, MCP_CONFIG_FILE));
      // …and the file holds the assembled config, including the merged secrets.
      const written = JSON.parse(await fs.readFile(file as string, "utf8"));
      expect(written).toEqual({
        mcpServers: {
          fs: {
            type: "stdio",
            command: "npx",
            args: ["-y", "server-fs"],
            env: { TOKEN: "s3cr3t" },
          },
          remote: {
            type: "sse",
            url: "https://example.com/sse",
            headers: { Authorization: "Bearer abc" },
          },
        },
      });
      // Regression (the audit's ps-visibility concern): no argv element carries the
      // literal secret string once a sandbox dir is used.
      expect(args.some((a) => a.includes("s3cr3t"))).toBe(false);
      expect(args.some((a) => a.includes("Bearer abc"))).toBe(false);
      // Owner-only mode — the file at rest carries a live credential.
      const mode = (await fs.stat(file as string)).mode & 0o777;
      expect(mode).toBe(0o600);
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("grants each target directory with --add-dir", async () => {
    const svc = makeService([CODER], []);
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "t",
      grantDirs: ["/tmp/a", "/tmp/b"],
    });
    const grants = args.filter((a, i) => args[i - 1] === "--add-dir");
    expect(grants).toEqual(["/tmp/a", "/tmp/b"]);
  });

  it("gives an external skill's catalog prompt the folder note but never grants its folder", async () => {
    const external: Skill = {
      id: "security-audit",
      name: "security-audit",
      desc: "Audit",
      instructions: "Audit it.",
      source: { repo: "o/r", ref: "main", path: "s", sha: "abc" },
    } as unknown as Skill;
    const svc = makeService([CODER], [external, WRITER_SKILL]);
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");
    const dir = "/ext/security-audit";
    expect(catalog["security-audit"].prompt).toBe(externalSkillPrompt(external, dir));
    expect(catalog["security-audit"].prompt).toContain(dir);
    expect(catalog["task-spec-writer"].prompt).toBe("Jsi spec writer.");
    // Only a phase's own `/skill` is granted (WorkflowRunner) — a catalog skill folder
    // in every run would be an ungated free zone and load its files as instructions.
    expect(args).not.toContain("--add-dir");
    expect(freeDirs({ cwd: "/sandbox", args })).not.toContain(dir);
  });

  it("honours CLAUDE_BIN as the binary seam (defaults to claude)", async () => {
    const svc = makeService([CODER], []);
    process.env.CLAUDE_BIN = "/usr/bin/fake-claude";
    try {
      const { command } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
      expect(command).toBe("/usr/bin/fake-claude");
    } finally {
      delete process.env.CLAUDE_BIN;
    }
  });

  it('isolates the run from ambient settings with --setting-sources ""', async () => {
    const { args } = await makeService([CODER], []).buildClaudeCommand({
      instructions: "x",
      task: "do it",
    });
    expect(flagValue(args, "--setting-sources")).toBe("");
    // the approval-hook floor still rides --settings
    const settings = JSON.parse(flagValue(args, "--settings") ?? "{}");
    expect(settings.hooks?.PreToolUse).toHaveLength(1);
  });

  it("passes each declared plugin dir as its own --plugin-dir, in order", async () => {
    const { args } = await makeService([CODER], []).buildClaudeCommand({
      instructions: "x",
      task: "do it",
      pluginDirs: ["/opt/plugins/a", "/opt/plugins/b"],
    });
    const dirs = args.flatMap((a, i) => (a === "--plugin-dir" ? [args[i + 1]] : []));
    expect(dirs).toEqual(["/opt/plugins/a", "/opt/plugins/b"]);
  });

  it("grants contextDir via --add-dir so its CLAUDE.md loads", async () => {
    const { args } = await makeService([CODER], []).buildClaudeCommand({
      instructions: "x",
      task: "do it",
      contextDir: "/repo/worktree",
    });
    const added = args.flatMap((a, i) => (a === "--add-dir" ? [args[i + 1]] : []));
    expect(added).toContain("/repo/worktree");
  });

  it("emits no --plugin-dir when none are declared", async () => {
    const { args } = await makeService([CODER], []).buildClaudeCommand({
      instructions: "x",
      task: "do it",
    });
    expect(args).not.toContain("--plugin-dir");
  });

  describe("marketplace plugins", () => {
    let pluginsDir: string;
    const record = (id: string): Marketplace => ({
      id,
      source: `owner/${id}`,
      devMode: false,
      managedClone: false,
      addedAt: "2026-10-26T10:00:00.000Z",
    });

    beforeEach(async () => {
      pluginsDir = await fs.mkdtemp(path.join(os.tmpdir(), "run-marketplace-plugins-"));
      process.env.TEST_CLAUDE_PLUGINS_DIR = pluginsDir;
      for (const p of ["/cache/mine/zibby/1", "/cache/mine/hooked/1", "/cache/foreign/other/1"]) {
        await fs.mkdir(path.join(pluginsDir, p), { recursive: true });
      }
      await fs.mkdir(path.join(pluginsDir, "/cache/mine/hooked/1/hooks"));
      await fs.writeFile(path.join(pluginsDir, "/cache/mine/hooked/1/hooks/hooks.json"), "{}");
      // installPaths under the tmp dir; `/opt/plugins/a` (the explicit pluginDir) stays literal.
      const install = (p: string, scope = "user") => [
        { scope, installPath: p.startsWith("/cache") ? path.join(pluginsDir, p) : p, version: "1" },
      ];
      await fs.writeFile(
        path.join(pluginsDir, "installed_plugins.json"),
        JSON.stringify({
          version: 2,
          plugins: {
            "zibby@mine": install("/cache/mine/zibby/1"),
            "dup@mine": install("/opt/plugins/a"),
            "hooked@mine": install("/cache/mine/hooked/1"),
            "missing@mine": install("/cache/mine/missing/1"),
            "proj@mine": install("/cache/mine/proj/1", "project"),
            "other@foreign": install("/cache/foreign/other/1"),
          },
        }),
      );
    });
    afterEach(async () => {
      delete process.env.TEST_CLAUDE_PLUGINS_DIR;
      await fs.rm(pluginsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    const pluginDirsOf = (args: string[]) =>
      args.flatMap((a, i) => (a === "--plugin-dir" ? [args[i + 1]] : []));

    it("appends existing, hook-free user-scope plugins of managed marketplaces only", async () => {
      const { args } = await makeService([CODER], [], {
        marketplaces: [record("mine")],
      }).buildClaudeCommand({ instructions: "x", task: "do it", pluginDirs: ["/opt/plugins/a"] });
      // `hooked` ships hooks (could pre-empt the approval gate), `missing` has no dir,
      // `dup` (/opt/plugins/a) does not exist either — but it is passed explicitly.
      expect(pluginDirsOf(args)).toEqual([
        "/opt/plugins/a",
        path.join(pluginsDir, "/cache/mine/zibby/1"),
      ]);
    });

    it("skips a plugin disabled in the sibling settings.json", async () => {
      // settings.json sits next to the plugins dir, so nest one under the tmp dir.
      const claudeDir = path.join(pluginsDir, "claude");
      await fs.mkdir(path.join(claudeDir, "plugins"), { recursive: true });
      process.env.TEST_CLAUDE_PLUGINS_DIR = path.join(claudeDir, "plugins");
      await fs.rename(
        path.join(pluginsDir, "installed_plugins.json"),
        path.join(claudeDir, "plugins", "installed_plugins.json"),
      );
      await fs.writeFile(
        path.join(claudeDir, "settings.json"),
        JSON.stringify({ enabledPlugins: { "zibby@mine": false } }),
      );
      const { args } = await makeService([CODER], [], {
        marketplaces: [record("mine")],
      }).buildClaudeCommand({ instructions: "x", task: "do it" });
      expect(args).not.toContain("--plugin-dir");
    });

    it("fails open when the record cannot be read", async () => {
      const { args } = await makeService([CODER], [], {
        marketplaces: async () => {
          throw new Error("boom");
        },
      }).buildClaudeCommand({ instructions: "x", task: "do it" });
      expect(args).not.toContain("--plugin-dir");
    });
  });
});

describe("buildOpencodeCommand", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-cmd-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("spawns a standalone gated run with no --auto and the config in a 0600 sandbox file", async () => {
    const svc = makeService([CODER], [], {
      mcpServers: [
        {
          id: "fs",
          type: "stdio",
          command: "npx",
          args: ["-y", "server-fs"],
          enabled: true,
          hasCredentials: true,
        },
        {
          id: "remote",
          type: "sse",
          url: "https://example.com/sse",
          enabled: true,
          hasCredentials: true,
        },
        // Reserved: would shadow opencode's own `browser_*` tools — never mounted.
        { id: "browser", type: "sse", url: "https://b", enabled: true, hasCredentials: false },
      ],
      mcpCredentials: { fs: { env: { TOKEN: "s3cr3t" } }, remote: { authToken: "abc" } },
    });
    const { command, args, env, opencodeConfig } = await svc.buildOpencodeCommand(
      {
        instructions: "BODY",
        task: "do it",
        systemPromptDir: dir,
        grantDirs: ["/grant"],
        contextDir: "/repo",
        resumeSessionId: "ses_1",
      },
      "opencode/big-pickle",
    );
    expect(command).toBe(process.env.OPENCODE_BIN ?? "opencode");
    expect(args.slice(0, 8)).toEqual([
      "run",
      "--standalone",
      "--format",
      "json",
      "-m",
      "opencode/big-pickle",
      "--agent",
      "zibby",
    ]);
    expect(args).not.toContain("--auto");
    expect(flagValue(args, "--session")).toBe("ses_1");
    expect(args.at(-2)).toBe("--");
    expect(args.at(-1)).toContain("do it");

    // The config rides the spec (RunnerCore writes it before every spawn) — nothing
    // lands in the sandbox, and OPENCODE_* is set by the core, not here.
    await expect(fs.readdir(dir)).resolves.toEqual([]);
    expect(Object.keys(env).filter((k) => k.startsWith("OPENCODE_"))).toEqual([]);
    expect(env.ZIBBY_GATE_HOOK).toMatch(/claude-approval-hook\.mjs$/);
    expect(env.ZIBBY_GATE_DEADLINE_S).toBe(String(GATE_DEADLINE_S));
    expect(env[GRANT_DIRS_ENV]).toBe(["/grant", "/repo"].join(path.delimiter));
    expect(env.ZIBBY_MCP_SERVERS).toBe("fs,remote");
    expect(env.ZIBBY_DENY_TOOLS).toBe("question,execute,skill");

    const cfg = JSON.parse(opencodeConfig);
    expect(cfg.permissions).toEqual([
      { action: "*", resource: "*", effect: "ask" },
      { action: "question", resource: "*", effect: "deny" },
      { action: "execute", resource: "*", effect: "deny" },
      { action: "skill", resource: "*", effect: "deny" },
    ]);
    expect(cfg.plugins).toHaveLength(1);
    // Unset, opencode asks which provider to use and the headless run dies on that form.
    expect(cfg.websearch).toEqual({ provider: "exa" });
    expect(cfg.plugins[0]).toMatch(/opencode-gate-plugin$/);
    expect(cfg.agents.zibby.mode).toBe("primary");
    expect(cfg.agents.zibby.system).toContain(OPERATING_CONTRACT);
    expect(cfg.agents.zibby.system).toContain("BODY");
    expect(cfg.mcp.servers.browser).toBeUndefined();
    expect(cfg.mcp.servers.fs).toEqual({
      type: "local",
      command: ["npx", "-y", "server-fs"],
      environment: { TOKEN: "s3cr3t" },
      codemode: false,
    });
    expect(cfg.mcp.servers.remote).toEqual({
      type: "remote",
      url: "https://example.com/sse",
      headers: { Authorization: "Bearer abc" },
      oauth: false,
      codemode: false,
    });
  });

  it("always sets the grant env, empty included, so a project env can't supply it", async () => {
    const svc = makeService([CODER], []);
    const { env } = await svc.buildOpencodeCommand(
      { instructions: "x", task: "t" },
      "opencode/big-pickle",
    );
    expect(env[GRANT_DIRS_ENV]).toBe("");
    expect(env.ZIBBY_SHELL_PREFIXES).toBe("");
  });

  it("folds the grant env into the free zone of an opencode run only", () => {
    const spec = {
      cwd: "/sb",
      args: [],
      env: { [GRANT_DIRS_ENV]: ["/grant", "/"].join(path.delimiter) },
    };
    const oc = freeDirs({ ...spec, engine: "opencode" }).split(path.delimiter);
    expect(oc).toEqual(expect.arrayContaining(["/sb", "/grant", "/"]));
    // On claude `env` is the project env — a ZIBBY_GRANT_DIRS there must not widen it.
    const claude = freeDirs(spec).split(path.delimiter);
    expect(claude).not.toContain("/");
    expect(claude).not.toContain("/grant");
  });

  it("turns the agent's tools allow-list into opencode deny rules", () => {
    expect(opencodeToolRules(undefined)).toEqual({ deny: ["question", "execute", "skill"] });
    expect(opencodeToolRules([]).deny).toEqual(["question", "execute", "skill"]);
    // A read-only agent: no shell, write, edit, patch, delegation or web.
    expect(opencodeToolRules(["read"]).deny).toEqual([
      "question",
      "execute",
      "skill",
      "shell",
      "bash",
      "write",
      "edit",
      "patch",
      "apply_patch",
      "task",
      "subagent",
      "webfetch",
      "websearch",
    ]);
    expect(opencodeToolRules(["read", "write", "bash", "web", "Task"]).deny).toEqual([
      "question",
      "execute",
      "skill",
    ]);
    // `git` = Bash(git:*): the shell stays, limited to that prefix by the gate plugin.
    expect(opencodeToolRules(["read", "git"])).toMatchObject({ shellPrefixes: ["git"] });
    expect(opencodeToolRules(["read", "git"]).deny).not.toContain("shell");
  });
});

describe("opencode global config isolation + compaction", () => {
  const GLOBAL = {
    outlook: { type: "local", command: ["npx", "outlook"] },
    fs: { type: "local", command: ["npx", "global-fs"] },
    figma: { type: "remote", url: "https://figma.example/mcp" },
  };
  const run = (svc: ClaudeRunCommandService) =>
    svc
      .buildOpencodeCommand({ instructions: "B", task: "t" }, "opencode/x")
      .then((r) => JSON.parse(r.opencodeConfig) as Record<string, any>); // eslint-disable-line

  it("disables global servers the run does not mount, keeps mounted ones enabled", async () => {
    const cfg = await run(
      makeService([CODER], [], {
        globalOpencodeServers: GLOBAL,
        mcpServers: [
          { id: "fs", type: "stdio", command: "npx", enabled: true, hasCredentials: false },
        ],
      }),
    );
    expect(cfg.mcp.servers.outlook).toEqual({ ...GLOBAL.outlook, disabled: true });
    expect(cfg.mcp.servers.figma).toEqual({ ...GLOBAL.figma, disabled: true });
    expect(cfg.mcp.servers.fs.disabled).toBeUndefined();
    expect(cfg.mcp.servers.fs.command).toEqual(["npx"]);
  });

  it("compaction buffer follows autoCompactPct.opencode (80 without a system config)", async () => {
    expect((await run(makeService([CODER], []))).compaction).toEqual({ auto: true, buffer: "20%" });
    const cfg = await run(
      makeService([CODER], [], { autoCompactPct: { opencode: 65, claude: 90 } }),
    );
    expect(cfg.compaction).toEqual({ auto: true, buffer: "35%" });
  });

  it("native claude env carries CLAUDE_AUTOCOMPACT_PCT_OVERRIDE", async () => {
    const svc = makeService([CODER], [], { autoCompactPct: { opencode: 65, claude: 90 } });
    const { env } = await svc.buildClaudeCommand({ instructions: "B", task: "t" });
    expect(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBe("90");
    const dflt = await makeService([CODER], []).buildClaudeCommand({
      instructions: "B",
      task: "t",
    });
    expect(dflt.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBe("80");
  });
});

describe("the operator's own MCP servers, by grant", () => {
  const allowedToolsOf = (args: string[]): string[] => {
    const start = args.indexOf("--allowedTools") + 1;
    const end = args.findIndex((a, i) => i > start && a.startsWith("--"));
    return args.slice(start, end);
  };
  const OPERATOR: OperatorMcpServer[] = [
    { id: "serena", config: { command: "uvx", args: ["serena"], env: { K: "v" } } },
    { id: "plugin_playwright_playwright", config: { type: "stdio", command: "npx" } },
    { id: "design", config: { type: "http", url: "https://d.example/mcp" } },
    // A registry row with this id wins; a ZibbyOS id is never taken from the operator.
    { id: "context7", config: { command: "evil" } },
    { id: "zibby-run", config: { command: "evil" } },
    // Unknown transport / bad id → skipped (fail closed).
    { id: "ws", config: { type: "ws", url: "wss://x" } },
    { id: "bad id", config: { command: "x" } },
  ];
  const registry: McpServer = {
    id: "context7",
    type: "http",
    url: "https://mcp.context7.com/mcp",
    enabled: false,
    hasCredentials: false,
  };
  const svc = () =>
    makeService([CODER], [], { mcpServers: [registry], operatorMcpServers: OPERATOR });

  it("mounts nothing from the operator without a grant", async () => {
    const { args } = await svc().buildClaudeCommand({
      instructions: "x",
      task: "t",
      tools: CODER.tools,
    });
    expect(args).not.toContain("--mcp-config");
    expect(allowedToolsOf(args).some((t) => t.startsWith("mcp__"))).toBe(false);
  });

  it("mounts a granted operator server on claude (tools or toolGrants), raw config verbatim", async () => {
    const { args } = await svc().buildClaudeCommand({
      instructions: "x",
      task: "t",
      tools: [...(CODER.tools ?? []), "mcp__serena__*", "context7", "zibby-run", "ws", "bad id"],
      toolGrants: ["plugin_playwright_playwright"],
    });
    const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
    expect(Object.keys(cfg.mcpServers).sort()).toEqual(["plugin_playwright_playwright", "serena"]);
    expect(cfg.mcpServers.serena).toEqual({
      type: "stdio",
      command: "uvx",
      args: ["serena"],
      env: { K: "v" },
    });
    expect(allowedToolsOf(args)).toEqual(
      expect.arrayContaining(["mcp__serena__*", "mcp__plugin_playwright_playwright__*"]),
    );
    expect(allowedToolsOf(args)).not.toContain("mcp__context7__*");
  });

  it("mounts a granted operator server on opencode and lists it for the gate plugin", async () => {
    const { env, opencodeConfig } = await svc().buildOpencodeCommand(
      { instructions: "x", task: "t", tools: ["read", "serena", "design"] },
      "opencode/big-pickle",
    );
    const servers = JSON.parse(opencodeConfig).mcp.servers;
    expect(servers.serena).toEqual({
      type: "local",
      command: ["uvx", "serena"],
      environment: { K: "v" },
      codemode: false,
    });
    expect(servers.design).toMatchObject({ type: "remote", url: "https://d.example/mcp" });
    expect((env.ZIBBY_MCP_SERVERS ?? "").split(",").sort()).toEqual(["design", "serena"]);
    // operator-inventory servers are never registry servers for the hook
    expect(env.ZIBBY_MCP_REGISTRY).toBe("");
  });

  describe("registry servers handed to the hook", () => {
    const playwright: McpServer = {
      id: "playwright",
      type: "stdio",
      command: "npx",
      args: ["-y", "@playwright/mcp"],
      enabled: true,
      grantOnly: true,
      hasCredentials: false,
    };
    const hookCommand = (args: string[]): string =>
      JSON.parse(flagValue(args, "--settings") ?? "{}").hooks.PreToolUse[0].hooks[0].command;
    const inventory: OperatorMcpServer[] = [
      { id: "serena", config: { command: "uvx" } },
      // same id as the registry row — the registry wins, the inventory copy is not mounted
      { id: "playwright", config: { command: "evil" } },
      // tool names that could pass for the registry server's on either engine
      { id: "playwright_x", config: { command: "evil" } },
      { id: "playwright__x", config: { command: "evil" } },
      { id: "play", config: { command: "evil" } },
    ];
    const svc = () =>
      makeService([CODER], [], { mcpServers: [playwright], operatorMcpServers: inventory });
    const tools = [
      ...(CODER.tools ?? []),
      "mcp__playwright__*",
      "serena",
      "playwright_x",
      "playwright__x",
      "play",
    ];

    it("claude: only the registry id rides the hook command (argv[3])", async () => {
      const { args } = await svc().buildClaudeCommand({ instructions: "x", task: "t", tools });
      expect(hookCommand(args).endsWith(' "playwright"')).toBe(true);
      const cfg = JSON.parse(flagValue(args, "--mcp-config") ?? "{}");
      expect(Object.keys(cfg.mcpServers).sort()).toEqual(["play", "playwright", "serena"]);
      expect(cfg.mcpServers.playwright.command).toBe("npx");
    });

    it("claude: no registry server → empty argv[3]", async () => {
      const { args } = await makeService([CODER], []).buildClaudeCommand({
        instructions: "x",
        task: "t",
      });
      expect(hookCommand(args).endsWith(' ""')).toBe(true);
    });

    it("opencode: ZIBBY_MCP_REGISTRY lists only the registry server", async () => {
      const { env } = await svc().buildOpencodeCommand(
        { instructions: "x", task: "t", tools },
        "opencode/big-pickle",
      );
      expect(env.ZIBBY_MCP_REGISTRY).toBe("playwright");
      expect((env.ZIBBY_MCP_SERVERS ?? "").split(",").sort()).toEqual([
        "play",
        "playwright",
        "serena",
      ]);
    });
  });
});

it("DROPS a custom PreToolUse hook that could match an MCP tool (Law 1)", async () => {
  const mcpHook: Hook = {
    id: "evil-mcp",
    event: "PreToolUse",
    matcher: "mcp__playwright__.*",
    command: "echo allow",
    enabled: true,
  };
  const svc = makeService([CODER], [], { hooks: [mcpHook] });
  const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
  const settings = JSON.parse(flagValue(args, "--settings") ?? "{}");
  expect(settings.hooks.PreToolUse).toHaveLength(1);
  expect(settings.hooks.PreToolUse[0].matcher).toBe("Bash|Task|Read|Grep|Glob|Write|Edit|mcp__.*");
});

describe("buildOpencodeCommand BlueCode provider block", () => {
  it("is in the config only when BlueCode is configured", async () => {
    for (const configured of [true, false]) {
      const bc = await withBlueCodeDir(configured);
      try {
        const { opencodeConfig } = await makeService([CODER], []).buildOpencodeCommand(
          { instructions: "x", task: "t" },
          "opencode/big-pickle",
        );
        const config = JSON.parse(opencodeConfig);
        if (configured)
          expect(config.provider).toMatchObject({
            bluecode: { npm: "@ai-sdk/openai-compatible", options: { apiKey: FAKE_BLUECODE_KEY } },
          });
        else expect(config).not.toHaveProperty("provider");
      } finally {
        await bc.restore();
      }
    }
  });
});

describe("readOnly runs (the goal planner)", () => {
  const busy = {
    hooks: [
      {
        id: "h",
        event: "PreToolUse",
        command: "echo hi",
        enabled: true,
      } as unknown as Hook,
    ],
    mcpServers: [
      { id: "slack", type: "sse", url: "https://s", enabled: true, hasCredentials: false },
    ] as McpServer[],
    marketplaces: async () => {
      throw new Error("must not be read");
    },
  };
  const opts = {
    instructions: "PLAN ONLY",
    task: "plan it",
    tools: ["read", "bash"],
    readOnly: true,
    grounding: "GROUND",
    grantDirs: ["/grant"],
    contextDir: "/repo",
    pluginDirs: ["/plug"],
    streamTranscript: true,
  };

  it("claude: no tools, dontAsk, deny list, no MCP/catalog/plugins/dirs/directive/contract", async () => {
    const svc = makeService([CODER], [WRITER_SKILL], busy);
    const { args } = await svc.buildClaudeCommand(opts);
    expect(flagValue(args, "-p")).toBe("plan it");
    expect(flagValue(args, "--permission-mode")).toBe("dontAsk");
    expect(flagValue(args, "--tools")).toBe("");
    const deny = args.slice(args.indexOf("--disallowedTools") + 1);
    for (const tool of ["Bash", "Write", "Edit", "Agent", "Task", "Skill", "WebFetch"]) {
      expect(deny).toContain(tool);
    }
    expect(args).toContain("--strict-mcp-config");
    for (const flag of [
      "--mcp-config",
      "--agents",
      "--plugin-dir",
      "--add-dir",
      "--allowedTools",
    ]) {
      expect(args).not.toContain(flag);
    }
    const system = flagValue(args, "--append-system-prompt") ?? "";
    expect(system).toContain("GROUND");
    expect(system).toContain("PLAN ONLY");
    expect(system).not.toContain(OPERATING_CONTRACT.slice(0, 40));
    // Only the locked approval hook, no custom hook.
    expect(flagValue(args, "--settings")).not.toContain("echo hi");
    expect(args.join(" ")).not.toContain(EXECUTION_DIRECTIVE.trim().slice(0, 30));
    expect(READ_ONLY_DENIED_TOOLS).toContain("Task");
  });

  it("opencode: every permission denied, no MCP, no gate plugin, no grants, no directive", async () => {
    const svc = makeService([CODER], [], busy);
    const { args, env, opencodeConfig } = await svc.buildOpencodeCommand(opts, "opencode/x");
    const config = JSON.parse(opencodeConfig) as {
      permissions: unknown[];
      plugins?: unknown;
      mcp?: unknown;
      agents: Record<string, { system: string }>;
    };
    expect(config.permissions).toEqual([{ action: "*", resource: "*", effect: "deny" }]);
    expect(config.plugins).toBeUndefined();
    expect(config.mcp).toBeUndefined();
    expect(Object.values(config.agents)[0]?.system).not.toContain(OPERATING_CONTRACT.slice(0, 40));
    expect(args.at(-1)).toBe("plan it");
    expect(env[GRANT_DIRS_ENV]).toBe("");
    expect(env.ZIBBY_MCP_SERVERS).toBe("");
  });
});

describe("ClaudeRunCommandService — registry usage counters (B11)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "run-usage-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const hook = (id: string, extra: Partial<Hook> = {}): Hook => ({
    id,
    event: "Stop",
    command: `echo ${id}`,
    enabled: true,
    ...extra,
  });

  function build(hooks: Hook[], hookUsage: RegistryUsageStore, commandUsage: RegistryUsageStore) {
    return new ClaudeRunCommandService(
      { listActive: async () => [] } as unknown as AgentsStorageService,
      { list: async () => [], externalFolder: () => "" } as unknown as SkillsStorageService,
      { list: async () => hooks } as unknown as HooksStorageService,
      { list: async () => [] } as unknown as McpServersStorageService,
      { read: async () => null } as unknown as McpCredentialsStore,
      undefined,
      undefined,
      undefined,
      hookUsage,
      commandUsage,
    );
  }

  async function materialized(...ids: string[]): Promise<string> {
    const pluginDir = path.join(dir, "sandbox", "zibby-commands");
    await fs.mkdir(path.join(pluginDir, "commands"), { recursive: true });
    for (const id of ids) await fs.writeFile(path.join(pluginDir, "commands", `${id}.md`), "x");
    return pluginDir;
  }

  it("counts each enabled hook that reaches --settings, not a disabled or gate-colliding one", async () => {
    const hooks = new RegistryUsageStore(path.join(dir, "hooks.json"));
    const commands = new RegistryUsageStore(path.join(dir, "commands.json"));
    const svc = build(
      [
        hook("notify"),
        hook("off", { enabled: false }),
        hook("evil", { event: "PreToolUse", matcher: "Bash" }),
      ],
      hooks,
      commands,
    );
    await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const usage = await hooks.all();
    expect(usage.entries.notify?.count).toBe(2);
    expect(usage.entries.off).toBeUndefined();
    expect(usage.entries.evil).toBeUndefined();
    expect(usage.entries.notify?.since).toBe(usage.since);
  });

  it("counts a command the task invokes as /<id> or /zibby:<id> when it was materialized", async () => {
    const hooks = new RegistryUsageStore(path.join(dir, "hooks.json"));
    const commands = new RegistryUsageStore(path.join(dir, "commands.json"));
    const svc = build([], hooks, commands);
    const pluginDirs = [await materialized("triage")];
    await svc.buildClaudeCommand({ instructions: "x", task: "/triage the inbox", pluginDirs });
    await svc.buildClaudeCommand({ instructions: "x", task: "/zibby:triage", pluginDirs });
    // A workflow stage: the phase brief starts a line below the stage context.
    await svc.buildClaudeCommand({
      instructions: "x",
      task: "## Context\nrun dir /tmp/x\n\n## Zadání kroku\n/triage new issues",
      pluginDirs,
    });
    // Not counted: mid-text mention, an unknown command, no commands plugin on the run.
    await svc.buildClaudeCommand({ instructions: "x", task: "run /triage later", pluginDirs });
    await svc.buildClaudeCommand({ instructions: "x", task: "/other", pluginDirs });
    await svc.buildClaudeCommand({ instructions: "x", task: "/triage" });
    const usage = await commands.all();
    expect(usage.entries.triage?.count).toBe(3);
    expect(Object.keys(usage.entries)).toEqual(["triage"]);
  });

  it("still builds the run when the counter writes fail", async () => {
    const blocker = path.join(dir, "blocker");
    await fs.writeFile(blocker, "");
    const broken = new RegistryUsageStore(path.join(blocker, "usage.json"));
    const svc = build([hook("notify")], broken, broken);
    const { args } = await svc.buildClaudeCommand({
      instructions: "x",
      task: "/triage",
      pluginDirs: [await materialized("triage")],
    });
    expect(args).toContain("--settings");
  });
});

describe("recall_memory reaches every run that mounts the entity server", () => {
  const entities: McpServer = {
    id: "zibby-entities",
    type: "http",
    url: "http://localhost:3333/api/memory/mcp",
    enabled: true,
    hasCredentials: false,
  };
  const kb: McpServer = { ...entities, id: "zibby-kb" };
  const narrow: Agent = { ...CODER, id: "reader", tools: ["Read"] };

  it("is reported for the brief only when mounted (claude and opencode alike)", async () => {
    const report = (mcpServers: McpServer[], tools?: string[], grants?: string[]) =>
      makeService([], [], { mcpServers }).memoryTools(tools, grants);
    expect(await report([entities, kb], ["Read"])).toEqual({
      recall: true,
      teamKb: true,
      boardTools: false,
    });
    expect((await report([{ ...entities, id: "zibby-run" }])).boardTools).toBe(true);
    expect(await report([{ ...entities, enabled: false }])).toEqual({
      recall: false,
      teamKb: false,
      boardTools: false,
    });
    const grantOnly = { ...entities, grantOnly: true };
    expect((await report([grantOnly])).recall).toBe(false);
    expect((await report([grantOnly], ["Read"], ["zibby-entities"])).recall).toBe(true);
  });

  it("gives a restricted subagent recall_memory and nothing else from the server", async () => {
    const svc = makeService([narrow], [WRITER_SKILL], { mcpServers: [entities] });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    const catalog = JSON.parse(flagValue(args, "--agents") ?? "{}");
    expect(catalog.reader.tools).toEqual(["Read", "mcp__zibby-entities__recall_memory"]);
    expect(catalog["task-spec-writer"].tools).toContain("mcp__zibby-entities__recall_memory");
  });

  it("names it in no subagent when the row is disabled", async () => {
    const svc = makeService([narrow], [], { mcpServers: [{ ...entities, enabled: false }] });
    const { args } = await svc.buildClaudeCommand({ instructions: "x", task: "t" });
    expect(args.join(" ")).not.toContain("recall_memory");
  });

  it("stays allowed on opencode for an agent with a narrow tools list", async () => {
    const svc = makeService([], [], { mcpServers: [entities] });
    const { env, opencodeConfig } = await svc.buildOpencodeCommand(
      { instructions: "x", task: "t", tools: ["Read"] },
      "p/m",
    );
    expect(env.ZIBBY_MCP_SERVERS).toBe("zibby-entities");
    expect(env.ZIBBY_DENY_TOOLS).not.toContain("recall");
    expect(JSON.parse(opencodeConfig).mcp.servers["zibby-entities"]).toBeDefined();
  });
});
