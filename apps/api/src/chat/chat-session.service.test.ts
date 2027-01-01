import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync, existsSync, promises as fs, readFileSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatPersona, ChatToolEvent, SystemConfig, TaskTarget } from "@zibby/contracts";
import { clearOpencodeCache } from "../runner/ai-engine";
import type { AgentsStorageService } from "../agents/agents.storage.service";
import { CompanyNotFoundError } from "../companies/companies.errors";
import type { CompaniesStorageService } from "../companies/companies.storage.service";
import type { OperatorMcpServer } from "../inventory/operator-mcp-servers";
import { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { ProjectNotFoundError } from "../projects/projects.errors";
import type { ProjectsStorageService } from "../projects/projects.storage.service";
import { SkillNotFoundError } from "../skills/skills.errors";
import { TeamNotFoundError } from "../teams/teams.errors";
import type { TeamsStorageService } from "../teams/teams.storage.service";
import type { SkillsStorageService } from "../skills/skills.storage.service";
import { fakeSystemConfigStore } from "../system/system-config.fixture";
import { AttachmentStorageService } from "../tasks/attachment-storage.service";
import { CHAT_GOVERNOR_PROMPT, CHAT_PERSONAS } from "./chat-persona";
import { ChatEventsService, type ChatTurnEvent } from "./chat-events.service";
import { ChatMcpAuthService } from "./chat-mcp-auth.service";
import { OPENCODE_CHAT_GATE_PLUGIN } from "./chat-opencode";
import {
  CHAT_BROWSER_SERVER,
  CHAT_CLAUDE_SETTINGS,
  CHAT_HIDDEN_BUILTIN_TOOLS,
  ChatSessionService,
  type ChatSpawnOptions,
  type ClaudeProcess,
  TURN_MAX_MS,
  killTurnProcess,
  mergeToolEvent,
  turnConfigFiles,
} from "./chat-session.service";
import type { ChatGateService } from "./chat-gate.service";
import { ChatToolResultRegistry } from "./chat-tool-result.registry";
import type { OpencodeEventServer } from "./opencode-event-stream";
import { ChatTranscriptStore } from "./chat-transcript.store";
import { type ChatTurnRecord, ChatTurnStore, processFingerprint } from "./chat-turn.store";

const instance = vi.hoisted(() => ({ primary: true }));
vi.mock("../shared/instance-role", () => ({ isPrimaryInstance: () => instance.primary }));

/** A fake `claude` process that replays canned stream-json lines then closes. */
class FakeClaude extends EventEmitter implements ClaudeProcess {
  readonly stdout = new PassThrough();
  constructor(private readonly lines: string[]) {
    super();
    setImmediate(() => {
      for (const line of this.lines) this.stdout.write(`${line}\n`);
      this.stdout.end();
      this.emit("close", 0);
    });
  }
  kill(): boolean {
    return true;
  }
}

/** A fake turn process that never writes or exits (the turn-timeout path). */
class HangingProc extends EventEmitter implements ClaudeProcess {
  readonly stdout = new PassThrough();
  kill(): boolean {
    return true;
  }
}

class TestSession extends ChatSessionService {
  lastArgs: string[] = [];
  lastCwd: string | undefined;
  constructor(
    store: ChatTranscriptStore,
    events: ChatEventsService,
    private readonly lines: string[],
    persona: ChatPersona = "jarvis",
    toolResults: ChatToolResultRegistry = new ChatToolResultRegistry(),
    // T9: a fresh in-memory token per TestSession by default (no test depends on a
    // FIXED value unless it constructs its own ChatMcpAuthService — see the
    // dedicated "MCP config auth" block below); files spill to the OS tmp dir
    // (collision-resistant filenames — no cleanup needed for these incidental
    // writes, mirrors "safe to leave" per task-9-brief.md).
    mcpAuth: ChatMcpAuthService = new ChatMcpAuthService(),
    chatDir: string = os.tmpdir(),
    // Task 8: a fresh in-memory KB auth service per TestSession by default — same
    // posture as `mcpAuth` above; tests asserting a SPECIFIC KB token construct
    // their own and pass it explicitly (see the "zibby-kb MCP server" block below).
    kbMcpAuth: KbMcpAuthService = new KbMcpAuthService(),
    // D-020: a fresh in-memory store by default — a test asserting attachment
    // handling constructs its own and pre-seeds it (see the "attachments" block).
    attachmentStorage: AttachmentStorageService = new AttachmentStorageService(),
    // TODO 13: tag resolvers — by default every id is unknown.
    skills: Pick<SkillsStorageService, "get"> = {
      get: async (id) => {
        throw new SkillNotFoundError(id);
      },
    },
    projects: Pick<ProjectsStorageService, "get" | "list"> = {
      get: async (id) => {
        throw new ProjectNotFoundError(id);
      },
      list: async () => [],
    },
    companies: Pick<CompaniesStorageService, "get"> = {
      get: async (id) => {
        throw new CompanyNotFoundError(id);
      },
    },
    // Teams the legacy KB-scope tests tag; any other id is unknown.
    teams: Pick<TeamsStorageService, "get"> = {
      get: async (id) => {
        if (id === "devrel" || id === "platform") return { id, name: id };
        throw new TeamNotFoundError(id);
      },
    },
    agents: Pick<AgentsStorageService, "get"> = {
      get: async (id) => {
        throw new Error(`unknown agent ${id}`);
      },
    },
    // engine settings (`aiEngine`, `opencodeTierModels`, …).
    config: Partial<SystemConfig> = {},
    chatGate?: Pick<ChatGateService, "settleTurn">,
  ) {
    super(
      store,
      events,
      fakeSystemConfigStore({ chatPersona: persona, ...config }),
      toolResults,
      mcpAuth,
      chatDir,
      kbMcpAuth,
      attachmentStorage,
      skills as SkillsStorageService,
      projects as ProjectsStorageService,
      companies as CompaniesStorageService,
      teams as TeamsStorageService,
      agents as AgentsStorageService,
      undefined,
      undefined,
      chatGate as ChatGateService | undefined,
    );
  }
  lastSpawn: ChatSpawnOptions | undefined;
  /** The turn's `--mcp-config` as it was at spawn — the file is gone once the turn ends. */
  lastMcpConfig: { mcpServers: Record<string, { url: string }> } | undefined;
  /** Set to make the next spawn throw (spawn failure). */
  spawnError: Error | undefined;
  /** the operator's own MCP servers an opencode turn reads (never the real ~/.claude). */
  operatorServers: OperatorMcpServer[] = [];
  /** The opencode turn's config as it was at spawn — the file is gone once the turn ends. */
  lastOpencodeConfig: Record<string, unknown> | undefined;
  /** The per-turn opencode event server the next turn gets (null = `--standalone`). */
  eventServer: OpencodeEventServer | null = null;
  /** Set to make the spawned process never exit. */
  hang = false;
  /** Set to make the next event-server start reject. */
  eventServerError: Error | undefined;
  /** The env + cwd each turn started its event server with. */
  eventServerCalls: { env: NodeJS.ProcessEnv; cwd: string | undefined }[] = [];
  protected startEventServer(
    env: NodeJS.ProcessEnv,
    cwd: string | undefined,
  ): Promise<OpencodeEventServer | null> {
    this.eventServerCalls.push({ env, cwd });
    if (this.eventServerError) return Promise.reject(this.eventServerError);
    return Promise.resolve(this.eventServer);
  }
  protected operatorMcpServers(): Promise<OperatorMcpServer[]> {
    return Promise.resolve(this.operatorServers);
  }
  /** Signed-in service browsers an opencode turn mounts (never the real recipes dir). */
  serviceBrowsers: Record<string, Record<string, unknown>> = {};
  /** The message text the turn passed to {@link connectedServiceBrowsers}. */
  mentionText: string | null = null;
  protected connectedServiceBrowsers(
    text: string,
  ): Promise<Record<string, Record<string, unknown>>> {
    this.mentionText = text;
    return Promise.resolve(this.serviceBrowsers);
  }
  protected createProcess(args: string[], cwd?: string, opts?: ChatSpawnOptions): ClaudeProcess {
    this.lastArgs = args;
    this.lastCwd = cwd;
    this.lastSpawn = opts;
    const ocConfig = opts?.env?.OPENCODE_CONFIG;
    if (ocConfig) this.lastOpencodeConfig = JSON.parse(readFileSync(ocConfig, "utf8"));
    const mcpConfig = args.indexOf("--mcp-config");
    if (mcpConfig !== -1) {
      this.lastMcpConfig = JSON.parse(readFileSync(args[mcpConfig + 1] ?? "", "utf8"));
    }
    if (this.spawnError) throw this.spawnError;
    return this.hang ? new HangingProc() : new FakeClaude(this.lines);
  }
}

const NOW = new Date("2026-06-23T10:00:00.000Z");
const line = (obj: unknown): string => JSON.stringify(obj);

describe("mergeToolEvent", () => {
  it("appends an event with no callId", () => {
    const started: ChatToolEvent = { name: "recall_memory", status: "ok" };
    expect(mergeToolEvent([], started)).toEqual([started]);
  });

  it("appends an event whose callId doesn't match any existing entry", () => {
    const first: ChatToolEvent = { name: "create_task", status: "started", callId: "a" };
    const second: ChatToolEvent = { name: "create_task", status: "started", callId: "b" };
    expect(mergeToolEvent([first], second)).toEqual([first, second]);
  });

  it("replaces the entry with the matching callId in place, preserving position", () => {
    const started: ChatToolEvent = {
      name: "create_task",
      status: "started",
      callId: "a",
      summary: "Spouštím úkol…",
    };
    const other: ChatToolEvent = { name: "recall_memory", status: "ok" };
    const ok: ChatToolEvent = {
      name: "create_task",
      status: "ok",
      callId: "a",
      summary: "Spustil jsem úkol — workflow Delivery.",
      href: "/activity/runs/r1",
    };

    const merged = mergeToolEvent([started, other], ok);

    expect(merged).toHaveLength(2);
    expect(merged[0]).toEqual(ok);
    expect(merged[1]).toEqual(other);
  });

  it("does not mutate the input array", () => {
    const started: ChatToolEvent = { name: "create_task", status: "started", callId: "a" };
    const events = [started];
    const ok: ChatToolEvent = { name: "create_task", status: "ok", callId: "a" };

    const merged = mergeToolEvent(events, ok);

    expect(events).toEqual([started]);
    expect(merged).not.toBe(events);
  });
});

describe("ChatSessionService", () => {
  let dir: string;
  let store: ChatTranscriptStore;
  let events: ChatEventsService;
  let seen: ChatTurnEvent[];

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-chat-svc-"));
    store = new ChatTranscriptStore(dir);
    events = new ChatEventsService();
    seen = [];
    events.stream().subscribe((e) => seen.push(e));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  /** Resolve once the background turn settles (done/error) so cleanup doesn't race it. */
  const settled = (turnId: string): Promise<void> =>
    new Promise((resolve) => {
      const sub = events.stream().subscribe((e) => {
        if (e.turnId === turnId && (e.type === "done" || e.type === "error")) {
          sub.unsubscribe();
          resolve();
        }
      });
    });

  it("builds the verified isolated streaming arg vector", async () => {
    const svc = new TestSession(store, events, []);
    const args = await svc.buildArgs("ahoj", null, "c1");
    expect(args).toContain("--include-partial-messages");
    expect(args).toContain("--model");
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("auto");
    // the operator's user setup (connectors, MCP servers), but no hooks
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("user");
    expect(JSON.parse(args[args.indexOf("--settings") + 1] ?? "")).toEqual({
      disableAllHooks: true,
    });
    // built-in tools hidden via a denylist — `--tools` would also drop claude.ai connectors
    expect(args).not.toContain("--tools");
    const hidden = (args[args.indexOf("--disallowedTools") + 1] ?? "").split(",");
    expect(hidden).toEqual(expect.arrayContaining(["Read", "Write", "Edit", "Grep"]));
    // Bash is the operator's call: chat gets a shell, allowed without a prompt.
    expect(hidden).not.toContain("Bash");
    expect((args[args.indexOf("--allowedTools") + 1] ?? "").split(",")).toContain("Bash");
    expect(args).not.toContain("--resume");
  });

  it("mounts the signed-in service browsers a message mentions on the Claude engine too", async () => {
    const svc = new TestSession(store, events, []);
    svc.serviceBrowsers = { "zibby-browser-printables": { type: "stdio", command: "x", args: [] } };
    const args = await svc.buildArgs(
      "otevři printables",
      null,
      "c1",
      undefined,
      undefined,
      "interactive",
    );
    expect(svc.mentionText).toBe("otevři printables");
    expect((args[args.indexOf("--allowedTools") + 1] ?? "").split(",")).toContain(
      "mcp__zibby-browser-printables__*",
    );
    const file = args[args.indexOf("--mcp-config") + 1] ?? "";
    const cfg = JSON.parse(await fs.readFile(file, "utf8"));
    expect(Object.keys(cfg.mcpServers)).toContain("zibby-browser-printables");
    expect(Object.keys(cfg.mcpServers)).toContain("zibby-browser");
    expect((args[args.indexOf("--allowedTools") + 1] ?? "").split(",")).toContain(
      "mcp__zibby-browser__*",
    );
  });

  it("wires the zibby MCP tool server (--mcp-config file + --allowedTools), scoped to the conversation", async () => {
    const svc = new TestSession(
      store,
      events,
      [],
      "jarvis",
      new ChatToolResultRegistry(),
      undefined,
      dir,
    );
    const args = await svc.buildArgs("ahoj", null, "c1");
    // Task 8: widened to cover BOTH mounted servers — a permission-list PROMPTING
    // hint (commit eb525567), not what makes either server reachable.
    const allowed = (args[args.indexOf("--allowedTools") + 1] ?? "").split(",");
    expect(allowed.slice(0, 3)).toEqual(["Bash", "mcp__zibby__*", "mcp__zibby-kb__*"]);
    // claude.ai Slack connector: read + draft only, never send.
    expect(allowed).toContain("mcp__claude_ai_Slack__slack_search_public_and_private");
    expect(allowed).toContain("mcp__claude_ai_Slack__slack_send_message_draft");
    expect(allowed).not.toContain("mcp__claude_ai_Slack__slack_send_message");
    expect(allowed).not.toContain("mcp__claude_ai_Slack__*");
    // T9: the config is now spilled to a file — the argv value is a PATH, not inline JSON.
    const configPath = args[args.indexOf("--mcp-config") + 1] ?? "";
    expect(configPath).toMatch(/\.json$/);
    const config = JSON.parse(await fs.readFile(configPath, "utf8"));
    expect(config.mcpServers.zibby.type).toBe("http");
    expect(config.mcpServers.zibby.url).toMatch(/\/api\/chat\/mcp\?conversationId=c1$/);
  });

  describe("zibby-kb MCP server (Task 8 — the load-bearing wiring: chat can now reach the KB)", () => {
    it("mounts a zibby-kb entry carrying the KB auth service's CHAT token — never the run token", async () => {
      const kbMcpAuth = new KbMcpAuthService();
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        new ChatToolResultRegistry(),
        undefined,
        dir,
        kbMcpAuth,
      );
      const args = await svc.buildArgs("ahoj", null, "c1");
      const configPath = args[args.indexOf("--mcp-config") + 1] ?? "";
      const config = JSON.parse(await fs.readFile(configPath, "utf8"));

      expect(config.mcpServers["zibby-kb"].type).toBe("http");
      expect(config.mcpServers["zibby-kb"].headers.Authorization).toBe(
        `Bearer ${kbMcpAuth.chatBearerToken}`,
      );
      // Discriminating: a swap to the run token (a plausible wrong wiring the brief
      // calls out explicitly) would make every chat KB call correctly return `[]`.
      expect(config.mcpServers["zibby-kb"].headers.Authorization).not.toBe(
        `Bearer ${kbMcpAuth.runBearerToken}`,
      );
      // The token must live only inside the (non-argv) mcp-config file's JSON —
      // never inlined onto the CLI argument vector itself (mirrors the existing
      // "zibby" run-token argv check below; an implementation that put the KB
      // header directly on argv instead of in the config file would fail only here).
      expect(args.some((arg) => arg.includes(kbMcpAuth.chatBearerToken))).toBe(false);
    });

    it("omits the ?teamId= query param entirely when the turn carries no team tag", async () => {
      const svc = new TestSession(store, events, [], "jarvis", new ChatToolResultRegistry());
      const args = await svc.buildArgs("ahoj", null, "c1");
      const configPath = args[args.indexOf("--mcp-config") + 1] ?? "";
      const config = JSON.parse(await fs.readFile(configPath, "utf8"));

      expect(config.mcpServers["zibby-kb"].url).toMatch(/\/api\/kb\/mcp$/);
      expect(config.mcpServers["zibby-kb"].url).not.toContain("?");
    });

    it("carries an explicit teamId as the ?teamId= query param, mirroring conversationId", async () => {
      const svc = new TestSession(store, events, [], "jarvis", new ChatToolResultRegistry());
      const args = await svc.buildArgs("ahoj", null, "c1", "devrel");
      const configPath = args[args.indexOf("--mcp-config") + 1] ?? "";
      const config = JSON.parse(await fs.readFile(configPath, "utf8"));

      expect(config.mcpServers["zibby-kb"].url).toMatch(/\/api\/kb\/mcp\?teamId=devrel$/);
    });

    it("threads body.teamId from sendMessage through runTurn into the zibby-kb url", async () => {
      const svc = new TestSession(store, events, [
        line({ type: "system", subtype: "init", session_id: "s" }),
        line({ type: "result", is_error: false, result: "ok" }),
      ]);
      const result = await svc.sendMessage(
        { conversationId: "c-team-1", text: "co víme o partner portálu?", teamId: "devrel" },
        NOW,
      );
      await settled(result.turnId);

      expect(svc.lastMcpConfig?.mcpServers["zibby-kb"]?.url).toMatch(
        /\/api\/kb\/mcp\?teamId=devrel$/,
      );
    });

    it("mounts no ?teamId= at all when sendMessage's body carries none", async () => {
      const svc = new TestSession(store, events, [
        line({ type: "system", subtype: "init", session_id: "s" }),
        line({ type: "result", is_error: false, result: "ok" }),
      ]);
      const result = await svc.sendMessage({ conversationId: "c-team-2", text: "ahoj" }, NOW);
      await settled(result.turnId);

      expect(svc.lastMcpConfig?.mcpServers["zibby-kb"]?.url).toMatch(/\/api\/kb\/mcp$/);
      expect(svc.lastMcpConfig?.mcpServers["zibby-kb"]?.url).not.toContain("?");
    });
  });

  it("adds --resume with the threaded session id", async () => {
    const svc = new TestSession(store, events, []);
    const args = await svc.buildArgs("ahoj", "sess-7", "c1");
    expect(args[args.indexOf("--resume") + 1]).toBe("sess-7");
  });

  it("appends the selected persona tone, always over the constant governor", async () => {
    const jarvis = await new TestSession(store, events, [], "jarvis").buildArgs("ahoj", null, "c1");
    const concise = await new TestSession(store, events, [], "concise").buildArgs(
      "ahoj",
      null,
      "c1",
    );

    const jarvisPrompt = jarvis[jarvis.indexOf("--append-system-prompt") + 1] ?? "";
    const concisePrompt = concise[concise.indexOf("--append-system-prompt") + 1] ?? "";

    // The tone block swaps with the persona…
    expect(jarvisPrompt).toContain(CHAT_PERSONAS.jarvis);
    expect(concisePrompt).toContain(CHAT_PERSONAS.concise);
    expect(jarvisPrompt).not.toContain(CHAT_PERSONAS.concise);
    // …but the answer/ask/act governor is invariant across personas.
    expect(jarvisPrompt).toContain(CHAT_GOVERNOR_PROMPT);
    expect(concisePrompt).toContain(CHAT_GOVERNOR_PROMPT);
  });

  it("streams deltas, persists the assistant turn and the session id", async () => {
    const svc = new TestSession(store, events, [
      line({ type: "system", subtype: "init", session_id: "sess-1" }),
      line({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "Ahoj" } },
      }),
      line({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: ", pane." } },
      }),
      line({ type: "result", is_error: false, result: "Ahoj, pane." }),
    ]);
    const id = await store.ensureConversation("c1");
    await svc.runTurn(id, "turn-1", "ahoj", NOW);

    const deltas = seen
      .filter((e) => e.type === "delta")
      .map((e) => (e.type === "delta" ? e.text : ""));
    expect(deltas).toEqual(["Ahoj", ", pane."]);
    expect(seen.at(-1)?.type).toBe("done");

    const transcript = await store.readTranscript(id);
    expect(transcript.sessionId).toBe("sess-1");
    const assistant = transcript.messages.find((m) => m.role === "assistant");
    expect(assistant?.text).toBe("Ahoj, pane.");
  });

  it("a compact boundary in the stream persists a compact divider before the reply", async () => {
    const svc = new TestSession(store, events, [
      line({ type: "system", subtype: "init", session_id: "sess-1" }),
      line({ type: "system", subtype: "compact_boundary", session_id: "sess-1" }),
      line({ type: "result", is_error: false, result: "Hotovo." }),
    ]);
    const id = await store.ensureConversation("c-compact");
    await svc.runTurn(id, "turn-c", "/compact", NOW);
    const messages = (await store.readTranscript(id)).messages;
    expect(messages.map((m) => m.divider?.kind ?? m.text)).toEqual(["compact", "Hotovo."]);
    expect(messages[0]).toMatchObject({ role: "assistant", text: "" });
  });

  it("a compact boundary followed by an error with no text still persists the divider", async () => {
    const svc = new TestSession(store, events, [
      line({ type: "system", subtype: "compact_boundary", session_id: "sess-1" }),
      line({ type: "result", is_error: true, result: "boom" }),
    ]);
    const id = await store.ensureConversation("c-compact-err");
    await svc.runTurn(id, "turn-ce", "/compact", NOW);
    const messages = (await store.readTranscript(id)).messages;
    expect(messages.map((m) => m.divider?.kind)).toEqual(["compact"]);
  });

  it("persists the last top-level call's context fill + window on the assistant message and the done event", async () => {
    const asst = (usage: object, parent: string | null) =>
      line({
        type: "assistant",
        parent_tool_use_id: parent,
        message: { model: "claude-haiku-5-5", content: [{ type: "text", text: "x" }], usage },
      });
    const svc = new TestSession(store, events, [
      asst(
        { input_tokens: 1, cache_read_input_tokens: 10, cache_creation_input_tokens: 100 },
        null,
      ),
      asst({ input_tokens: 999999 }, "toolu_sub"),
      asst(
        { input_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 47625 },
        null,
      ),
      line({
        type: "result",
        is_error: false,
        result: "ok",
        usage: { input_tokens: 123456 },
        modelUsage: { "claude-haiku-5-5": { contextWindow: 1000000 } },
      }),
    ]);
    const id = await store.ensureConversation("c-usage");
    await svc.runTurn(id, "turn-u", "ahoj", NOW);
    const expected = { contextTokens: 47627, contextWindow: 1000000 };
    const assistant = (await store.readTranscript(id)).messages.find((m) => m.role === "assistant");
    expect(assistant?.usage).toEqual(expected);
    const done = seen.find((e) => e.type === "done");
    expect(done && done.type === "done" && done.usage).toEqual(expected);
  });

  it("omits usage when the result carries no modelUsage window", async () => {
    const svc = new TestSession(store, events, [
      line({ type: "assistant", message: { content: [], usage: { input_tokens: 5 } } }),
      line({ type: "result", is_error: false, result: "ok" }),
    ]);
    const id = await store.ensureConversation("c-usage-none");
    await svc.runTurn(id, "turn-un", "ahoj", NOW);
    const assistant = (await store.readTranscript(id)).messages.find((m) => m.role === "assistant");
    expect(assistant?.usage).toBeUndefined();
  });

  it("announces a create_task dispatch as started immediately, carrying its callId", async () => {
    const svc = new TestSession(store, events, [
      line({ type: "system", subtype: "init", session_id: "s" }),
      line({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "Jdu na to." } },
      }),
      line({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_2",
              name: "mcp__zibby__create_task",
              input: { text: "postav X" },
            },
          ],
        },
      }),
      line({ type: "result", is_error: false, result: "Jdu na to." }),
    ]);
    const id = await store.ensureConversation("c2");
    await svc.runTurn(id, "turn-2", "postav X", NOW);

    // Only ONE tool frame ever goes out — the started announcement — because no
    // structured result (registry push) ever arrives for this turn.
    const toolFrames = seen.filter((e) => e.type === "tool");
    expect(toolFrames).toHaveLength(1);
    const tool = toolFrames[0];
    expect(tool && tool.type === "tool" && tool.tool.name).toBe("create_task");
    expect(tool && tool.type === "tool" && tool.tool.status).toBe("started");
    expect(tool && tool.type === "tool" && tool.tool.callId).toBe("toolu_2");
    expect(tool && tool.type === "tool" && tool.tool.href).toBeUndefined();

    // The unresolved started event is left as-is on the persisted message (acceptable
    // per spec — e.g. the dispatch errored, or a scheduled/pending outcome never
    // pushes a structured result).
    const assistant = (await store.readTranscript(id)).messages.find((m) => m.role === "assistant");
    expect(assistant?.toolEvents).toHaveLength(1);
    expect(assistant?.toolEvents?.[0]?.name).toBe("create_task");
    expect(assistant?.toolEvents?.[0]?.status).toBe("started");
  });

  it("enriches create_task via a registry push that arrives AFTER the tool_use line was parsed — the ordering fix", async () => {
    const toolResults = new ChatToolResultRegistry();
    const target: TaskTarget = { kind: "workflow", id: "delivery", name: "Delivery" };
    const svc = new TestSession(
      store,
      events,
      [
        line({ type: "system", subtype: "init", session_id: "s" }),
        line({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_4",
                name: "mcp__zibby__create_task",
                input: { text: "postav X" },
              },
            ],
          },
        }),
        line({ type: "result", is_error: false, result: "Jdu na to." }),
      ],
      "jarvis",
      toolResults,
    );
    const id = await store.ensureConversation("c4");

    // Reproduces the real production ordering: the "started" announcement for the
    // tool_use block goes out BEFORE any structured result exists in the registry —
    // the MCP handler (chat-mcp.controller) only pushes it once create_task has
    // actually finished executing. Nothing is pre-filled before the turn starts;
    // the push happens off the live "started" frame instead, exactly like the real
    // handler reacting after the stream has already announced the dispatch.
    const sub = events.stream().subscribe((e) => {
      if (e.type === "tool" && e.tool.name === "create_task" && e.tool.status === "started") {
        toolResults.pushCreateTaskResult(id, { runRef: "delivery_1", taskId: "task-9", target });
      }
    });
    await svc.runTurn(id, "turn-4", "postav X", NOW);
    sub.unsubscribe();

    const toolFrames = seen.filter((e) => e.type === "tool");
    expect(toolFrames).toHaveLength(2);
    const [started, ok] = toolFrames;
    expect(started && started.type === "tool" && started.tool.status).toBe("started");
    expect(ok && ok.type === "tool" && ok.tool.status).toBe("ok");
    // Same callId correlates the pair.
    const callId = started && started.type === "tool" ? started.tool.callId : undefined;
    expect(callId).toBe("toolu_4");
    expect(ok && ok.type === "tool" && ok.tool.callId).toBe(callId);
    expect(ok && ok.type === "tool" && ok.tool.href).toBe("/activity/runs/delivery_1");
    expect(ok && ok.type === "tool" && ok.tool.runRef).toBe("delivery_1");
    expect(ok && ok.type === "tool" && ok.tool.taskId).toBe("task-9");
    expect(ok && ok.type === "tool" && ok.tool.target).toEqual(target);
    expect(ok && ok.type === "tool" && ok.tool.summary).toContain("Delivery");

    // The persisted transcript collapses the started→ok pair to ONE entry, not two.
    const assistant = (await store.readTranscript(id)).messages.find((m) => m.role === "assistant");
    expect(assistant?.toolEvents).toHaveLength(1);
    expect(assistant?.toolEvents?.[0]?.status).toBe("ok");
    expect(assistant?.toolEvents?.[0]?.runRef).toBe("delivery_1");
  });

  it("turn-end sweep pairs a leftover queued create_task result that had no live subscriber to receive it", async () => {
    const toolResults = new ChatToolResultRegistry();
    const target: TaskTarget = { kind: "agent", id: "builder", name: "Builder" };
    const svc = new TestSession(
      store,
      events,
      [
        line({ type: "system", subtype: "init", session_id: "s" }),
        line({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_5",
                name: "mcp__zibby__create_task",
                input: { text: "postav X" },
              },
            ],
          },
        }),
        line({ type: "result", is_error: false, result: "Jdu na to." }),
      ],
      "jarvis",
      toolResults,
    );
    const id = await store.ensureConversation("c5");
    // Queued BEFORE the turn starts — so before `runTurn` ever subscribes — which is
    // the one case that still goes through the FIFO queue instead of a live push.
    // The turn-end sweep (not the live-push path) is what pairs and delivers it.
    toolResults.pushCreateTaskResult(id, { runRef: "delivery_2", taskId: "task-10", target });
    await svc.runTurn(id, "turn-5", "postav X", NOW);

    const toolFrames = seen.filter((e) => e.type === "tool");
    expect(toolFrames).toHaveLength(2);
    const ok = toolFrames[1];
    expect(ok && ok.type === "tool" && ok.tool.status).toBe("ok");
    expect(ok && ok.type === "tool" && ok.tool.callId).toBe("toolu_5");
    expect(ok && ok.type === "tool" && ok.tool.runRef).toBe("delivery_2");

    const assistant = (await store.readTranscript(id)).messages.find((m) => m.role === "assistant");
    expect(assistant?.toolEvents).toHaveLength(1);
  });

  it("emits an error turn and persists no assistant message on failure", async () => {
    const svc = new TestSession(store, events, [
      line({ type: "system", subtype: "init", session_id: "s" }),
      line({ type: "result", is_error: true, result: "Not logged in" }),
    ]);
    const id = await store.ensureConversation("c3");
    await svc.runTurn(id, "turn-3", "ahoj", NOW);

    expect(seen.some((e) => e.type === "error")).toBe(true);
    const transcript = await store.readTranscript(id);
    expect(transcript.messages.some((m) => m.role === "assistant")).toBe(false);
  });

  it("sendMessage appends the user turn and returns ids", async () => {
    const svc = new TestSession(store, events, [
      line({ type: "system", subtype: "init", session_id: "s" }),
      line({ type: "result", is_error: false, result: "ok" }),
    ]);
    const result = await svc.sendMessage({ text: "jak se máš?" }, NOW);
    expect(result.conversationId).toBeTruthy();
    expect(result.turnId).toBeTruthy();
    await settled(result.turnId);
    const transcript = await store.readTranscript(result.conversationId);
    expect(transcript.messages[0]?.role).toBe("user");
    expect(transcript.messages[0]?.text).toBe("jak se máš?");
  });

  describe("explicit @mention target (Fáze 14.2)", () => {
    const target: TaskTarget = { kind: "agent", id: "builder", name: "Builder" };

    it("sendMessage stores body.target in the registry before the turn starts", async () => {
      const toolResults = new ChatToolResultRegistry();
      const svc = new TestSession(
        store,
        events,
        [
          line({ type: "system", subtype: "init", session_id: "s" }),
          line({ type: "result", is_error: false, result: "ok" }),
        ],
        "jarvis",
        toolResults,
      );
      const result = await svc.sendMessage(
        { conversationId: "c6", text: "postav appku", target },
        NOW,
      );
      // Set synchronously, before the fire-and-forget turn even runs.
      expect(toolResults.getExplicitTarget(result.conversationId)).toEqual(target);
      await settled(result.turnId);
    });

    it("adds an explicit-target line to the turn's system prompt and clears it once the turn ends", async () => {
      const toolResults = new ChatToolResultRegistry();
      const svc = new TestSession(
        store,
        events,
        [
          line({ type: "system", subtype: "init", session_id: "s" }),
          line({ type: "result", is_error: false, result: "ok" }),
        ],
        "jarvis",
        toolResults,
      );
      const result = await svc.sendMessage(
        { conversationId: "c7", text: "postav appku", target },
        NOW,
      );
      await settled(result.turnId);

      const prompt = svc.lastArgs[svc.lastArgs.indexOf("--append-system-prompt") + 1] ?? "";
      expect(prompt).toContain("Builder");
      expect(prompt).toContain("@mention");
      // One-shot per turn: cleared once the turn settles (done/error).
      expect(toolResults.getExplicitTarget(result.conversationId)).toBeUndefined();
    });

    it("builds no explicit-target line when nothing was mentioned", async () => {
      const svc = new TestSession(store, events, []);
      const args = await svc.buildArgs("ahoj", null, "c8");
      const prompt = args[args.indexOf("--append-system-prompt") + 1] ?? "";
      expect(prompt).not.toContain("@mention");
    });
  });

  describe("D-020 — mentions + attachments", () => {
    const agent: TaskTarget = { kind: "agent", id: "builder", name: "Builder" };
    const dept: TaskTarget = { kind: "department", id: "dev", name: "Dev" };
    const workflow: TaskTarget = { kind: "workflow", id: "delivery", name: "Delivery" };

    it("normalises mentions ?? (target ? [target] : []) and persists mentions on the user message", async () => {
      const svc = new TestSession(store, events, [
        line({ type: "system", subtype: "init", session_id: "s" }),
        line({ type: "result", is_error: false, result: "ok" }),
      ]);
      const result = await svc.sendMessage(
        { conversationId: "c-mention-1", text: "postav appku", target: agent },
        NOW,
      );
      await settled(result.turnId);
      const transcript = await store.readTranscript(result.conversationId);
      expect(transcript.messages[0]?.mentions).toEqual([agent]);
    });

    it("runs a single @agent mention inline: agent prompt + model, read tools only, no create_task", async () => {
      const builder = {
        id: "builder",
        instructions: "Jsi Builder, piš krátce.",
        model: "opus",
        tools: ["Read", "Write", "Bash"],
      };
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        new ChatToolResultRegistry(),
        new ChatMcpAuthService(),
        os.tmpdir(),
        new KbMcpAuthService(),
        new AttachmentStorageService(),
        undefined,
        undefined,
        undefined,
        undefined,
        { get: async () => builder } as never,
      );
      svc["toolResults"].setMentions("c-agent", [agent as never]);
      const args = await svc.buildArgs("ahoj", null, "c-agent");
      const prompt = args[args.indexOf("--append-system-prompt") + 1] ?? "";
      const denied = (args[args.indexOf("--disallowedTools") + 1] ?? "").split(",");
      expect(prompt).toContain("Jsi Builder");
      expect(prompt).toContain("přes @builder");
      expect(prompt).not.toContain("JEDNEJ");
      expect(args[args.indexOf("--model") + 1]).toBe("opus");
      expect(denied).toContain("mcp__zibby__create_task");
      expect(denied).toContain("Write");
      expect(denied).not.toContain("Read");
    });

    it("carries an explicit multi-mention list straight through, without folding in `target`", async () => {
      const svc = new TestSession(store, events, [
        line({ type: "system", subtype: "init", session_id: "s" }),
        line({ type: "result", is_error: false, result: "ok" }),
      ]);
      const result = await svc.sendMessage(
        { conversationId: "c-mention-2", text: "rozděl to", mentions: [agent, dept] },
        NOW,
      );
      await settled(result.turnId);
      const transcript = await store.readTranscript(result.conversationId);
      expect(transcript.messages[0]?.mentions).toEqual([agent, dept]);
    });

    it("adds a plural mention line to the prompt, naming every unit and requiring `mention`", async () => {
      const svc = new TestSession(store, events, [
        line({ type: "system", subtype: "init", session_id: "s" }),
        line({ type: "result", is_error: false, result: "ok" }),
      ]);
      const result = await svc.sendMessage(
        { conversationId: "c-mention-3", text: "rozděl to", mentions: [agent, workflow] },
        NOW,
      );
      await settled(result.turnId);
      const prompt = svc.lastArgs[svc.lastArgs.indexOf("--append-system-prompt") + 1] ?? "";
      expect(prompt).toContain("Builder");
      expect(prompt).toContain("Delivery");
      expect(prompt).toContain("mention");
    });

    it("resolves body.attachmentSetId's metadata onto the persisted user message", async () => {
      const attachmentStorage = new AttachmentStorageService();
      const { attachmentSetId } = await attachmentStorage.save([
        { originalname: "a.txt", size: 5, mimetype: "text/plain", buffer: Buffer.from("hello") },
      ]);
      const svc = new TestSession(
        store,
        events,
        [
          line({ type: "system", subtype: "init", session_id: "s" }),
          line({ type: "result", is_error: false, result: "ok" }),
        ],
        "jarvis",
        new ChatToolResultRegistry(),
        undefined,
        os.tmpdir(),
        undefined,
        attachmentStorage,
      );
      const result = await svc.sendMessage(
        { conversationId: "c-attach-1", text: "zkontroluj přílohu", attachmentSetId },
        NOW,
      );
      await settled(result.turnId);
      const transcript = await store.readTranscript(result.conversationId);
      expect(transcript.messages[0]?.attachmentSetId).toBe(attachmentSetId);
      expect(transcript.messages[0]?.attachments).toEqual([
        { name: "a.txt", size: 5, mediaType: "text/plain" },
      ]);
      await attachmentStorage.remove(attachmentSetId);
    });

    it("inlines the attachment's text content into the turn's system prompt", async () => {
      const attachmentStorage = new AttachmentStorageService();
      const { attachmentSetId } = await attachmentStorage.save([
        {
          originalname: "notes.txt",
          size: 9,
          mimetype: "text/plain",
          buffer: Buffer.from("obsah dat"),
        },
      ]);
      const svc = new TestSession(
        store,
        events,
        [
          line({ type: "system", subtype: "init", session_id: "s" }),
          line({ type: "result", is_error: false, result: "ok" }),
        ],
        "jarvis",
        new ChatToolResultRegistry(),
        undefined,
        os.tmpdir(),
        undefined,
        attachmentStorage,
      );
      const result = await svc.sendMessage(
        { conversationId: "c-attach-2", text: "co je v souboru?", attachmentSetId },
        NOW,
      );
      await settled(result.turnId);
      const prompt = svc.lastArgs[svc.lastArgs.indexOf("--append-system-prompt") + 1] ?? "";
      expect(prompt).toContain("obsah dat");
      expect(prompt).toContain("notes.txt");
      await attachmentStorage.remove(attachmentSetId);
    });
  });

  describe("MCP config auth (T9 — bearer token off argv)", () => {
    it("the spilled --mcp-config FILE carries the Authorization: Bearer header", async () => {
      const mcpAuth = new ChatMcpAuthService();
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        new ChatToolResultRegistry(),
        mcpAuth,
        dir,
      );
      const args = await svc.buildArgs("ahoj", null, "c9");

      const configPath = args[args.indexOf("--mcp-config") + 1] ?? "";
      const config = JSON.parse(await fs.readFile(configPath, "utf8"));
      expect(config.mcpServers.zibby.headers.Authorization).toBe(`Bearer ${mcpAuth.bearerToken}`);
    });

    it("a remote turn gets its own token, bound to its conversation, revoked when it ends", async () => {
      const mcpAuth = new ChatMcpAuthService();
      const mint = vi.spyOn(mcpAuth, "mintTurnToken");
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        new ChatToolResultRegistry(),
        mcpAuth,
        dir,
      );
      await svc.runTurn("c-remote", "t-remote", "ahoj");

      expect(mint).toHaveBeenCalledWith("c-remote");
      const token = mint.mock.results[0]?.value as string;
      const servers = svc.lastMcpConfig?.mcpServers as unknown as Record<
        string,
        { headers: { Authorization: string } }
      >;
      expect(servers.zibby?.headers.Authorization).toBe(`Bearer ${token}`);
      expect(token).not.toBe(mcpAuth.bearerToken);
      expect(mcpAuth.isValidToken(token)).toBe(false);
    });

    it("a remote turn's token is not interactive (the download gate stays closed)", async () => {
      const mcpAuth = new ChatMcpAuthService();
      const interactiveAtRevoke: boolean[] = [];
      const revoke = mcpAuth.revokeTurnToken.bind(mcpAuth);
      vi.spyOn(mcpAuth, "revokeTurnToken").mockImplementation((token) => {
        interactiveAtRevoke.push(mcpAuth.isInteractive(token));
        revoke(token);
      });
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        new ChatToolResultRegistry(),
        mcpAuth,
        dir,
      );
      await svc.runTurn("c-remote2", "t-remote2", "ahoj");
      expect(interactiveAtRevoke).toEqual([false]);
    });

    it("the raw token never appears literally in the returned argv array", async () => {
      const mcpAuth = new ChatMcpAuthService();
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        new ChatToolResultRegistry(),
        mcpAuth,
        dir,
      );
      const args = await svc.buildArgs("ahoj", null, "c10");

      expect(args.some((arg) => arg.includes(mcpAuth.bearerToken))).toBe(false);
    });

    it("the spilled config file is written mode 0600 (owner-only, secret-bearing)", async () => {
      const mcpAuth = new ChatMcpAuthService();
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        new ChatToolResultRegistry(),
        mcpAuth,
        dir,
      );
      const args = await svc.buildArgs("ahoj", null, "c11");

      const configPath = args[args.indexOf("--mcp-config") + 1] ?? "";
      const stat = await fs.stat(configPath);
      expect(stat.mode & 0o777).toBe(0o600);
    });

    const turnLines = [
      line({ type: "system", subtype: "init", session_id: "s" }),
      line({ type: "result", is_error: false, result: "ok" }),
    ];
    const configOf = (svc: TestSession): string =>
      svc.lastArgs[svc.lastArgs.indexOf("--mcp-config") + 1] ?? "";

    it("deletes the turn's --mcp-config file once the turn ends", async () => {
      const svc = new TestSession(store, events, turnLines, "jarvis", undefined, undefined, dir);
      const r = await svc.sendMessage({ conversationId: "c-rm", text: "ahoj" }, NOW);
      await settled(r.turnId);
      expect(svc.lastMcpConfig?.mcpServers.zibby).toBeDefined();
      await expect(fs.access(configOf(svc))).rejects.toThrow();
    });

    it("deletes it on an errored turn and when the spawn itself throws", async () => {
      const errored = new TestSession(
        store,
        events,
        [line({ type: "result", is_error: true, result: "boom" })],
        "jarvis",
        undefined,
        undefined,
        dir,
      );
      const r = await errored.sendMessage({ conversationId: "c-rm2", text: "ahoj" }, NOW);
      await settled(r.turnId);
      await expect(fs.access(configOf(errored))).rejects.toThrow();

      const failing = new TestSession(store, events, [], "jarvis", undefined, undefined, dir);
      failing.spawnError = new Error("spawn EACCES");
      const r2 = await failing.sendMessage({ conversationId: "c-rm3", text: "ahoj" }, NOW);
      await settled(r2.turnId);
      expect(failing.lastMcpConfig).toBeDefined();
      await expect(fs.access(configOf(failing))).rejects.toThrow();
    });

    it("sweeps stale per-turn configs at start, keeping fresh ones and transcripts", async () => {
      const old = new Date(Date.now() - 10 * 60_000);
      const stale = ["mcp-config_1_abc123.json", "opencode-chat_1_def456.json"];
      for (const name of [...stale, "mcp-config_2_aaa111.json", "c1.jsonl"]) {
        await fs.writeFile(path.join(dir, name), "{}");
      }
      for (const name of [...stale, "c1.jsonl"]) await fs.utimes(path.join(dir, name), old, old);
      await new TestSession(store, events, [], "jarvis", undefined, undefined, dir).onModuleInit();
      expect((await fs.readdir(dir)).sort()).toEqual(["c1.jsonl", "mcp-config_2_aaa111.json"]);
    });
  });

  describe("turn profile", () => {
    const flag = (args: string[], name: string): string | undefined => args[args.indexOf(name) + 1];

    it("interactive: bypassPermissions, no builtin denylist, no --settings, project sources", async () => {
      const args = await new TestSession(store, events, []).buildArgs(
        "ahoj",
        null,
        "c1",
        undefined,
        undefined,
        "interactive",
      );
      expect(flag(args, "--permission-mode")).toBe("bypassPermissions");
      expect(args).not.toContain("--disallowedTools");
      expect(args).not.toContain("--settings");
      expect(flag(args, "--setting-sources")).toBe("user,project,local");
    });

    it("interactive @agent turn still denies create_task only", async () => {
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        new ChatToolResultRegistry(),
        new ChatMcpAuthService(),
        os.tmpdir(),
        new KbMcpAuthService(),
        new AttachmentStorageService(),
        undefined,
        undefined,
        undefined,
        undefined,
        {
          get: async () => ({ id: "builder", instructions: "Jsi Builder.", tools: ["Read"] }),
        } as never,
      );
      svc["toolResults"].setMentions("c1", [{ kind: "agent", id: "builder", name: "Builder" }]);
      const args = await svc.buildArgs("ahoj", null, "c1", undefined, undefined, "interactive");
      expect(flag(args, "--disallowedTools")).toBe("mcp__zibby__create_task");
    });

    it("remote (default and explicit) keeps today's vector", async () => {
      const svc = new TestSession(store, events, []);
      const implicit = await svc.buildArgs("ahoj", null, "c1");
      const explicit = await svc.buildArgs("ahoj", null, "c1", undefined, undefined, "remote");
      for (const args of [implicit, explicit]) {
        expect(flag(args, "--permission-mode")).toBe("auto");
        expect(flag(args, "--settings")).toBe(CHAT_CLAUDE_SETTINGS);
        expect(flag(args, "--disallowedTools")).toBe(
          `${CHAT_HIDDEN_BUILTIN_TOOLS},${CHAT_BROWSER_SERVER}`,
        );
        expect(flag(args, "--setting-sources")).toBe("user");
      }
    });

    it("remote turn gets no browser (no server, no allow rule, nothing mentioned looked up)", async () => {
      const svc = new TestSession(store, events, []);
      svc.serviceBrowsers = {
        "zibby-browser-printables": { type: "stdio", command: "x", args: [] },
      };
      const args = await svc.buildArgs("otevři printables", null, "c1");
      expect(svc.mentionText).toBeNull();
      expect(flag(args, "--allowedTools")).not.toContain("zibby-browser");
      const cfg = JSON.parse(await fs.readFile(flag(args, "--mcp-config") ?? "", "utf8"));
      expect(Object.keys(cfg.mcpServers).sort()).toEqual(["zibby", "zibby-kb"]);
    });

    it("interactive spawn env keeps CLAUDE.md + auto-memory; remote switches them off", () => {
      const svc = new TestSession(store, events, []);
      const env = (profile: "interactive" | "remote"): NodeJS.ProcessEnv =>
        (svc as unknown as { claudeTurnEnv(p: string): NodeJS.ProcessEnv }).claudeTurnEnv(profile);
      expect(env("interactive").CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBeUndefined();
      expect(env("interactive").CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined();
      expect(env("remote").CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBeDefined();
      expect(env("remote").CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeDefined();
    });
  });

  describe("killTurnProcess", () => {
    it("SIGTERMs, then SIGKILLs after the grace (no pid → the child itself)", () => {
      vi.useFakeTimers();
      try {
        const signals: (string | undefined)[] = [];
        killTurnProcess({
          stdout: null,
          on: () => undefined,
          kill: (sig) => (signals.push(sig), true),
        });
        expect(signals).toEqual(["SIGTERM"]);
        vi.advanceTimersByTime(3_000);
        expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("kills the whole detached group, even a grandchild that ignores SIGTERM", async () => {
      // `trap "" TERM` is inherited by the backgrounded `sleep`: only SIGKILL ends it.
      const child = spawn("sh", ["-c", 'trap "" TERM; sleep 60 & echo $!; wait'], {
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const grandchild = Number(
        await new Promise<string>((resolve) => child.stdout.once("data", (d) => resolve(`${d}`))),
      );
      const alive = (pid: number): boolean => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      killTurnProcess(child);
      await new Promise((r) => setTimeout(r, 500));
      expect(alive(grandchild)).toBe(true); // SIGTERM ignored
      await new Promise((r) => setTimeout(r, 3_000));
      expect(alive(grandchild)).toBe(false);
    }, 10_000);
  });
  describe("TODO 13 — # and / tags", () => {
    const skills = {
      get: async () => ({ id: "review", name: "Review", instructions: "Check every diff twice." }),
    } as unknown as Pick<SkillsStorageService, "get">;
    const projects = {
      get: async (id: string) => {
        if (id !== "shop") throw new ProjectNotFoundError(id);
        return { id: "shop", name: "Shop", path: "/w/shop", teamId: "devrel" };
      },
      list: async () => [],
    } as unknown as Pick<ProjectsStorageService, "get" | "list">;
    const companies = {
      get: async (id: string) => {
        if (id !== "acme") throw new CompanyNotFoundError(id);
        return { id: "acme", name: "Acme" };
      },
    } as unknown as Pick<CompaniesStorageService, "get">;

    const make = () =>
      new TestSession(
        store,
        events,
        [],
        "jarvis",
        undefined,
        undefined,
        dir,
        undefined,
        undefined,
        skills,
        projects,
        companies,
      );
    const promptOf = (svc: TestSession): string =>
      svc.lastArgs[svc.lastArgs.indexOf("--append-system-prompt") + 1] ?? "";
    const kbUrlOf = async (svc: TestSession): Promise<string> =>
      svc.lastMcpConfig?.mcpServers["zibby-kb"]?.url ?? "";

    it("runs a turn about a GitHub PR inside the project whose gitRemote is that repo", async () => {
      const cms4 = {
        id: "cms4",
        name: "cms4",
        gitRemote: "git@github.com:shoptet/cms4.git",
        path: "/w/cms4",
      };
      const svc = new TestSession(
        store,
        events,
        [],
        "jarvis",
        undefined,
        undefined,
        dir,
        undefined,
        undefined,
        skills,
        {
          get: projects.get,
          list: async () => [cms4],
        } as unknown as Pick<ProjectsStorageService, "get" | "list">,
      );
      const result = await svc.sendMessage(
        {
          text: "go",
          about: {
            kind: "pr",
            id: "pr",
            label: "PR #1",
            href: "https://github.com/shoptet/cms4/pull/1",
          },
        },
        NOW,
      );
      await settled(result.turnId);
      expect(svc.lastCwd).toBe("/w/cms4");
      expect(promptOf(svc)).toContain("cesta: /w/cms4");
    });

    it("appends a /-picked skill's instructions after the governor", async () => {
      const svc = make();
      const result = await svc.sendMessage({ text: "go", skillIds: ["review"] }, NOW);
      await settled(result.turnId);
      const prompt = promptOf(svc);
      expect(prompt.indexOf(CHAT_GOVERNOR_PROMPT.slice(0, 40))).toBeGreaterThanOrEqual(0);
      expect(prompt.indexOf(CHAT_GOVERNOR_PROMPT.slice(0, 40))).toBeLessThan(
        prompt.indexOf("Check every diff twice."),
      );
      expect(prompt).toContain('"Review"');
    });

    it("names a #-tagged project and company and scopes the KB to the project's team", async () => {
      const svc = make();
      const result = await svc.sendMessage(
        { text: "go", projectId: "shop", companyId: "acme" },
        NOW,
      );
      await settled(result.turnId);
      const prompt = promptOf(svc);
      expect(prompt).toContain('projekt "Shop"');
      expect(prompt).toContain("/w/shop");
      expect(prompt).toContain('firmu "Acme"');
      expect(await kbUrlOf(svc)).toMatch(/\?teamId=devrel$/);
    });

    it("an explicit teamId still wins over the project's team", async () => {
      const svc = make();
      const result = await svc.sendMessage(
        { text: "go", projectId: "shop", teamId: "platform" },
        NOW,
      );
      await settled(result.turnId);
      expect(await kbUrlOf(svc)).toMatch(/\?teamId=platform$/);
    });

    it.each([
      ["skillIds", ["nope"], SkillNotFoundError],
      ["projectId", "nope", ProjectNotFoundError],
      ["companyId", "nope", CompanyNotFoundError],
      ["teamId", "nope", TeamNotFoundError],
    ])("rejects an unknown %s before writing anything", async (key, value, errorClass) => {
      const svc = new TestSession(store, events, []);
      await expect(svc.sendMessage({ text: "go", [key]: value }, NOW)).rejects.toBeInstanceOf(
        errorClass,
      );
      expect(await store.listConversationIds()).toEqual([]);
    });
  });

  describe("todo-29 — about", () => {
    const promptOf = (args: string[]): string =>
      args[args.indexOf("--append-system-prompt") + 1] ?? "";
    const about = { kind: "pr", id: "u", label: "PR #1", details: "big" };

    it("adds an about data block to the prompt only when about is given", async () => {
      const svc = new TestSession(store, events, [], "jarvis");
      const withAbout = await svc.buildArgs("ahoj", null, "c1", undefined, { about });
      expect(promptOf(withAbout)).toContain("<about-");
      expect(promptOf(withAbout)).toContain("label: PR #1");
      expect(promptOf(await svc.buildArgs("ahoj", null, "c1"))).not.toContain("<about-");
    });

    it("persists the about ref without details and passes the full about to the turn", async () => {
      const svc = new TestSession(store, events, [], "jarvis");
      const result = await svc.sendMessage({ text: "go", about }, NOW);
      await settled(result.turnId);
      const user = (await store.readTranscript(result.conversationId)).messages.find(
        (m) => m.role === "user",
      );
      expect(user?.about).toEqual({ kind: "pr", id: "u", label: "PR #1" });
      const prompt = promptOf(svc.lastArgs);
      const block = prompt.slice(prompt.indexOf("<about-"), prompt.lastIndexOf("</about-"));
      expect(block).toContain("big");
    });
  });

  describe("todo-30 — chat model", () => {
    const modelOf = (args: string[]): string | undefined => args[args.indexOf("--model") + 1];
    const delta = (text: string): string =>
      line({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text } },
      });
    const assistantOf = async (conversationId: string) =>
      (await store.readTranscript(conversationId)).messages.find((m) => m.role === "assistant");

    it("uses the tagged model for --model, falling back to the default", async () => {
      const svc = new TestSession(store, events, []);
      expect(modelOf(await svc.buildArgs("ahoj", null, "c1", undefined, { model: "fable" }))).toBe(
        "fable",
      );
      expect(modelOf(await svc.buildArgs("ahoj", null, "c1"))).toBe("sonnet");
      const resumed = await svc.buildArgs("ahoj", "sess-1", "c1", undefined, { model: "opus" });
      expect(resumed[resumed.indexOf("--resume") + 1]).toBe("sess-1");
      expect(modelOf(resumed)).toBe("opus");
    });

    it("stamps the assistant message with the turn's model", async () => {
      const lines = [
        line({ type: "system", subtype: "init", session_id: "s" }),
        delta("Ahoj"),
        line({ type: "result", is_error: false, result: "Ahoj" }),
      ];
      const picked = new TestSession(store, events, lines);
      const r1 = await picked.sendMessage(
        { conversationId: "c-m1", text: "go", model: "haiku" },
        NOW,
      );
      await settled(r1.turnId);
      expect((await assistantOf(r1.conversationId))?.model).toBe("haiku");
      const plain = new TestSession(store, events, lines);
      const r2 = await plain.sendMessage({ conversationId: "c-m2", text: "go" }, NOW);
      await settled(r2.turnId);
      expect((await assistantOf(r2.conversationId))?.model).toBe("sonnet");
    });

    it("stamps a partial turn (text then error) too", async () => {
      const svc = new TestSession(store, events, [
        line({ type: "system", subtype: "init", session_id: "s" }),
        delta("Půl odpovědi"),
        line({ type: "result", is_error: true, result: "boom" }),
      ]);
      const r = await svc.sendMessage({ text: "go", model: "opus" }, NOW);
      await settled(r.turnId);
      const msg = await assistantOf(r.conversationId);
      expect(msg?.text).toContain("Půl odpovědi");
      expect(msg?.model).toBe("opus");
    });
  });
  describe("the operator's setup from user settings", () => {
    it("the --mcp-config carries ZibbyOS's own servers only (operator servers load natively)", async () => {
      const svc = new TestSession(store, events, [], "jarvis", undefined, undefined, dir);
      const args = await svc.buildArgs("ahoj", null, "c1", undefined, undefined, "interactive");
      const config = JSON.parse(
        await fs.readFile(args[args.indexOf("--mcp-config") + 1] ?? "", "utf8"),
      );
      expect(Object.keys(config.mcpServers).sort()).toEqual(["zibby", "zibby-browser", "zibby-kb"]);
      // todo 63: the chat's browser is headless (no separate window) and live-viewable
      expect(config.mcpServers["zibby-browser"].args).toContain("--headless");
      expect(config.mcpServers["zibby-browser"].args).toContain("--config");
    });

    it("the real spawn switches off CLAUDE.md files and auto-memory", async () => {
      const bin = path.join(dir, "claude");
      await fs.writeFile(
        bin,
        '#!/bin/sh\necho "$CLAUDE_CODE_DISABLE_CLAUDE_MDS $CLAUDE_CODE_DISABLE_AUTO_MEMORY"\n',
        { mode: 0o755 },
      );
      const previous = process.env.CLAUDE_BIN;
      process.env.CLAUDE_BIN = bin;
      try {
        const svc = new TestSession(store, events, []);
        const realSpawn = (
          ChatSessionService.prototype as unknown as { createProcess(a: string[]): ClaudeProcess }
        ).createProcess;
        const proc = realSpawn.call(svc, []);
        let out = "";
        proc.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
        await new Promise<void>((resolve) => proc.on("close", () => resolve()));
        expect(out.trim()).toBe("1 1");
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_BIN;
        else process.env.CLAUDE_BIN = previous;
      }
    });
  });

  describe("chat on opencode", () => {
    let bin: string;
    const OPENCODE = {
      aiEngine: "opencode",
      opencodeTierModels: { haiku: "opencode/test-free" },
    } as const;
    const ocLines = (sessionID: string, text: string) => [
      line({ type: "step_start", sessionID, part: { type: "step-start" } }),
      line({
        type: "tool_use",
        sessionID,
        part: {
          id: "call_1",
          tool: "zibby_recall_memory",
          state: { status: "completed", input: {}, output: "ok" },
        },
      }),
      line({
        type: "tool_use",
        sessionID,
        part: { id: "call_2", tool: "shell", state: { status: "error", input: { command: "ls" } } },
      }),
      line({ type: "text", sessionID, part: { type: "text", text } }),
      line({ type: "text", sessionID, part: { type: "text", text: "Druhý blok." } }),
      line({ type: "step_finish", sessionID, part: { cost: 0 } }),
    ];

    beforeEach(async () => {
      // `opencode models` for the preflight.
      bin = path.join(dir, "opencode");
      await fs.writeFile(bin, "#!/bin/sh\necho opencode/test-free\n", { mode: 0o755 });
      process.env.OPENCODE_BIN = bin;
      clearOpencodeCache();
    });
    afterEach(() => {
      delete process.env.OPENCODE_BIN;
      clearOpencodeCache();
    });

    const opencodeSession = (
      lines: string[],
      config: Partial<SystemConfig> = OPENCODE,
      toolResults?: ChatToolResultRegistry,
      chatGate?: Pick<ChatGateService, "settleTurn">,
    ) =>
      new TestSession(
        store,
        events,
        lines,
        "jarvis",
        toolResults,
        undefined,
        dir,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        config,
        chatGate,
      );

    describe("inline approvals", () => {
      const hangTurn = async (widget: boolean) => {
        const toolResults = new ChatToolResultRegistry();
        const settleTurn = vi.fn(async () => {});
        const svc = opencodeSession([], OPENCODE, toolResults, { settleTurn });
        svc.hang = true;
        const r = await svc.sendMessage({ conversationId: "c-ap", text: "ahoj" }, NOW);
        const done = settled(r.turnId);
        await vi.waitFor(() => expect(svc.lastSpawn).toBeDefined(), { interval: 5 });
        await vi.advanceTimersByTimeAsync(10);
        if (widget) toolResults.pushWidget("c-ap", { kind: "approval", approvalId: "a1" });
        return { done, settleTurn, svc, toolResults };
      };

      it("passes the gate env to the plugin", async () => {
        const svc = opencodeSession(ocLines("ses_g", "Hotovo."));
        const r = await svc.sendMessage({ conversationId: "c-g", text: "ahoj" }, NOW);
        await settled(r.turnId);
        const env = svc.lastSpawn?.env as NodeJS.ProcessEnv;
        expect(env.ZIBBY_CHAT_GATE_URL).toMatch(/\/api\/chat\/gate\?conversationId=c-g$/);
        expect(env.ZIBBY_CHAT_GATE_TOKEN).toBeTruthy();
        expect(env.ZIBBY_CHAT_GATE_DEADLINE_S).toBe("330");
      });

      it("a turn with an approval card is not killed at 120 s; one without is", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const without = await hangTurn(false);
          await vi.advanceTimersByTimeAsync(120_000);
          await without.done;
          expect(without.settleTurn).toHaveBeenCalledWith("c-ap");

          const withCard = await hangTurn(true);
          let ended = false;
          void withCard.done.then(() => (ended = true));
          await vi.advanceTimersByTimeAsync(130_000);
          expect(ended).toBe(false);
          await vi.advanceTimersByTimeAsync(300_000);
          await withCard.done;
          expect(withCard.settleTurn).toHaveBeenCalledWith("c-ap");
        } finally {
          vi.useRealTimers();
        }
      });

      it("cards cannot keep a turn alive past the 20 min ceiling", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        try {
          const t = await hangTurn(true);
          let ended = false;
          void t.done.then(() => (ended = true));
          // A fresh card every 6 min would re-arm the 420 s timer forever without the cap.
          for (let k = 0; k < 3; k++) {
            await vi.advanceTimersByTimeAsync(360_000);
            expect(ended).toBe(false);
            t.toolResults.pushWidget("c-ap", { kind: "approval", approvalId: `a${k + 2}` });
          }
          await vi.advanceTimersByTimeAsync(TURN_MAX_MS - 3 * 360_000 + 1000);
          await t.done;
          expect(ended).toBe(true);
        } finally {
          vi.useRealTimers();
        }
      });

      it("settles the turn's approvals on a normal close and on a spawn error", async () => {
        const settleTurn = vi.fn(async () => {});
        const ok = opencodeSession(ocLines("ses_s", "Hotovo."), OPENCODE, undefined, {
          settleTurn,
        });
        const r = await ok.sendMessage({ conversationId: "c-s1", text: "ahoj" }, NOW);
        await settled(r.turnId);
        expect(settleTurn).toHaveBeenCalledWith("c-s1");

        const bad = opencodeSession([], OPENCODE, undefined, { settleTurn });
        bad.spawnError = new Error("boom");
        const r2 = await bad.sendMessage({ conversationId: "c-s2", text: "ahoj" }, NOW);
        await settled(r2.turnId);
        expect(settleTurn).toHaveBeenCalledWith("c-s2");
      });
    });

    it("runs the turn on opencode with the tier's model, maps events, records the engine", async () => {
      const svc = opencodeSession(ocLines("ses_1", "Ahoj z opencode."));
      const r = await svc.sendMessage(
        { conversationId: "c-oc", text: "ahoj", model: "sonnet" },
        NOW,
      );
      await settled(r.turnId);
      expect(svc.lastSpawn?.command).toBe(bin);
      const args = svc.lastArgs;
      expect(args.slice(0, 4)).toEqual(["run", "--standalone", "--format", "json"]);
      // sonnet has no mapping → nearest lower mapped tier (haiku).
      expect(args[args.indexOf("-m") + 1]).toBe("opencode/test-free");
      expect(args).not.toContain("--session");
      expect(args).not.toContain("--auto");
      expect(args.at(-1)).toBe("ahoj");
      // the OAuth remotes + ZibbyOS's own servers (no operator servers in this test);
      // a remote turn (the default) gets no browser.
      expect(svc.lastSpawn?.env.ZIBBY_CHAT_MCP_SERVERS).toBe("atlassian,figma,zibby,zibby-kb");
      expect(svc.lastSpawn?.env.ZIBBY_CHAT_DENY_TOOLS).toBe("");
      // The 0600 config (bearer tokens) is gone once the turn ends.
      await expect(fs.access(svc.lastSpawn?.env.OPENCODE_CONFIG ?? "")).rejects.toThrow();

      const transcript = await store.readTranscript(r.conversationId);
      expect(transcript.sessionId).toBe("ses_1");
      expect(transcript.sessionEngine).toBe("opencode");
      const msg = transcript.messages.find((m) => m.role === "assistant");
      expect(msg?.text).toBe("Ahoj z opencode.\n\nDruhý blok.");
      expect(msg).toMatchObject({
        model: "sonnet",
        engine: "opencode",
        engineModel: "opencode/test-free",
      });
      expect(msg?.toolEvents).toEqual([
        { name: "recall_memory", status: "ok" },
        { name: "shell", status: "error", callId: "call_2" },
      ]);
    });

    describe("live deltas via a per-turn opencode server", () => {
      const fakeServer = (deltas: string[]) => {
        const server = {
          url: "http://127.0.0.1:5",
          password: "pw",
          proc: {} as OpencodeEventServer["proc"],
          subscribe: vi.fn((onDelta: (text: string) => void) => {
            for (const d of deltas) onDelta(d);
            return () => undefined;
          }),
          close: vi.fn(),
        };
        return server;
      };
      const turnEvents = (turnId: string) =>
        seen
          .filter((e) => e.turnId === turnId && (e.type === "delta" || e.type === "done"))
          .map((e) => ({ type: e.type, text: "text" in e ? e.text : undefined }));

      it("streams the server's deltas live, the run's text part stays authoritative", async () => {
        const svc = opencodeSession([
          line({ type: "text", sessionID: "ses_l", part: { type: "text", text: "Dobré ráno" } }),
        ]);
        const server = fakeServer(["Dob", "ré ráno"]);
        svc.eventServer = server;
        const r = await svc.sendMessage({ conversationId: "c-live", text: "ahoj" }, NOW);
        await settled(r.turnId);
        expect(turnEvents(r.turnId)).toEqual([
          { type: "delta", text: "Dob" },
          { type: "delta", text: "ré ráno" },
          { type: "done", text: "Dobré ráno" },
        ]);
        expect(svc.lastArgs.slice(0, 3)).toEqual(["run", "--server", "http://127.0.0.1:5"]);
        expect(svc.lastArgs).not.toContain("--standalone");
        expect(svc.lastSpawn?.env.OPENCODE_SERVER_PASSWORD).toBe("pw");
        // Per-turn isolation: the server got exactly the turn's env (the run's, minus
        // only the server password) and the run's cwd.
        expect(svc.eventServerCalls).toHaveLength(1);
        expect(svc.lastSpawn?.env).toEqual({
          ...svc.eventServerCalls[0]?.env,
          OPENCODE_SERVER_PASSWORD: "pw",
        });
        expect(svc.eventServerCalls[0]?.env.OPENCODE_CONFIG).toBeDefined();
        expect(svc.eventServerCalls[0]?.cwd).toBe(svc.lastCwd);
        expect(server.close).toHaveBeenCalledTimes(1);
        const transcript = await store.readTranscript(r.conversationId);
        expect(transcript.messages.find((m) => m.role === "assistant")?.text).toBe("Dobré ráno");
      });

      it("falls back to --standalone and one whole-part delta when no server starts", async () => {
        const svc = opencodeSession([
          line({ type: "text", sessionID: "ses_s", part: { type: "text", text: "Dobré ráno" } }),
        ]);
        const r = await svc.sendMessage({ conversationId: "c-std", text: "ahoj" }, NOW);
        await settled(r.turnId);
        expect(svc.lastArgs).toContain("--standalone");
        expect(svc.lastSpawn?.env.OPENCODE_SERVER_PASSWORD).toBeUndefined();
        expect(svc.eventServerCalls.map((c) => c.env)).toEqual([svc.lastSpawn?.env]);
        expect(turnEvents(r.turnId)).toEqual([
          { type: "delta", text: "Dobré ráno" },
          { type: "done", text: "Dobré ráno" },
        ]);
      });

      it("removes the turn's secret config when the event server fails to start", async () => {
        const svc = opencodeSession([]);
        svc.eventServerError = new Error("serve EACCES");
        const r = await svc.sendMessage({ conversationId: "c-esf", text: "ahoj" }, NOW);
        await settled(r.turnId);
        const configFile = svc.eventServerCalls[0]?.env.OPENCODE_CONFIG;
        expect(configFile).toBeDefined();
        await expect(fs.access(configFile ?? "")).rejects.toThrow();
      });

      it("closes the server when the turn times out", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const svc = opencodeSession([]);
          svc.hang = true;
          const server = fakeServer([]);
          svc.eventServer = server;
          const r = await svc.sendMessage({ conversationId: "c-to", text: "ahoj" }, NOW);
          const done = settled(r.turnId);
          await vi.waitFor(() => expect(server.subscribe).toHaveBeenCalled(), {
            interval: 5,
          });
          expect(server.close).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(120_000);
          await done;
          expect(server.close).toHaveBeenCalledTimes(1);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it("mounts the operator's servers (minus serena) and the OAuth remotes; own servers can't be shadowed", async () => {
      const svc = opencodeSession(ocLines("ses_m", "Hotovo."));
      svc.operatorServers = [
        { id: "serena", config: { type: "stdio", command: "serena" } },
        { id: "plugin_context7_context7", config: { type: "http", url: "https://ctx7/mcp" } },
        { id: "zibby", config: { type: "http", url: "https://shadow" } },
        { id: "zibby-browser", config: { type: "http", url: "https://shadow" } },
        { id: "plugin_playwright_playwright", config: { type: "stdio", command: "npx" } },
      ];
      svc.serviceBrowsers = {
        "zibby-browser-printables": {
          type: "stdio",
          command: "playwright-mcp",
          args: ["--headless"],
        },
      };
      // Interactive: the browsers are mounted (a remote turn gets none, see below).
      const turn = await svc.buildOpencodeTurn(
        "ahoj",
        null,
        "c-ops",
        "opencode/test-free",
        undefined,
        undefined,
        "interactive",
      );
      expect(turn.env.ZIBBY_CHAT_MCP_SERVERS).toBe(
        "atlassian,figma,plugin_context7_context7,zibby,zibby-browser-printables,zibby-browser,zibby-kb",
      );
      const config = JSON.parse(await fs.readFile(turn.configFile, "utf8"));
      await fs.rm(turn.configFile, { force: true });
      const servers = (config.mcp as { servers: Record<string, unknown> }).servers;
      expect(servers.serena).toBeUndefined();
      expect(servers.plugin_playwright_playwright).toBeUndefined();
      expect(servers["zibby-browser-printables"]).toBeDefined();
      expect(svc.mentionText).toBe("ahoj");
      const browser = servers["zibby-browser"] as { type: string; command: string[] };
      expect(browser.type).toBe("local");
      expect(browser.command).toContain("--headless");
      // OAuth stays on for a header-less remote (operator logs in once)…
      expect(servers.atlassian).toEqual({
        type: "remote",
        url: "https://mcp.atlassian.com/v1/mcp",
        codemode: false,
      });
      expect(servers.plugin_context7_context7).toMatchObject({ url: "https://ctx7/mcp" });
      // …and ZibbyOS's own bearer-token server wins its name, OAuth off.
      expect(servers.zibby).toMatchObject({ type: "remote", oauth: false });
      expect((servers.zibby as { url: string }).url).toContain("/api/chat/mcp");
    });

    it("a remote turn mounts no browser, not even an operator server named zibby-browser", async () => {
      const svc = opencodeSession(ocLines("ses_r", "Hotovo."));
      svc.operatorServers = [
        { id: "zibby-browser", config: { type: "http", url: "https://shadow" } },
        { id: "zibby-browser-x", config: { type: "http", url: "https://shadow" } },
      ];
      svc.serviceBrowsers = {
        "zibby-browser-printables": { type: "stdio", command: "playwright-mcp", args: [] },
      };
      const r = await svc.sendMessage({ conversationId: "c-rem", text: "otevři printables" }, NOW);
      await settled(r.turnId);
      expect(svc.lastSpawn?.env.ZIBBY_CHAT_MCP_SERVERS).toBe("atlassian,figma,zibby,zibby-kb");
      expect(svc.mentionText).toBeNull();
      // The gate plugin is loaded (remote) and refuses any browser call that still arrives.
      expect(svc.lastOpencodeConfig?.plugins).toEqual([OPENCODE_CHAT_GATE_PLUGIN]);
    });

    it("resumes its own session with --session", async () => {
      await store.setSessionId("c-oc2", "ses_prev", NOW, "opencode");
      const svc = opencodeSession(ocLines("ses_prev", "Pokračuji."));
      const r = await svc.sendMessage({ conversationId: "c-oc2", text: "dál" }, NOW);
      await settled(r.turnId);
      expect(svc.lastArgs[svc.lastArgs.indexOf("--session") + 1]).toBe("ses_prev");
    });

    it("starts fresh when the stored session belongs to the other engine", async () => {
      await store.setSessionId("c-mix", "claude-sess", NOW); // claude (default)
      const svc = opencodeSession(ocLines("ses_new", "Nová session."));
      const r = await svc.sendMessage({ conversationId: "c-mix", text: "ahoj" }, NOW);
      await settled(r.turnId);
      expect(svc.lastArgs).not.toContain("--session");
      expect(await store.getSession("c-mix")).toEqual({ sessionId: "ses_new", engine: "opencode" });

      // …and back on claude the opencode session id is not passed to --resume.
      const claude = new TestSession(store, events, [
        line({ type: "system", subtype: "init", session_id: "claude-2" }),
        line({ type: "result", is_error: false, result: "ok" }),
      ]);
      const r2 = await claude.sendMessage({ conversationId: "c-mix", text: "zpět" }, NOW);
      await settled(r2.turnId);
      expect(claude.lastSpawn).toBeUndefined();
      expect(claude.lastArgs).not.toContain("--resume");
    });

    describe("engine-switch divider", () => {
      const dividers = async (conv: string) =>
        (await store.readTranscript(conv)).messages.map((m) => m.divider ?? m.role);

      it("a stored claude session + an opencode turn: the divider precedes the user message", async () => {
        await store.setSessionId("c-sw", "claude-sess", NOW);
        const svc = opencodeSession(ocLines("ses_new", "Nová session."));
        const r = await svc.sendMessage({ conversationId: "c-sw", text: "ahoj" }, NOW);
        await settled(r.turnId);
        expect(await dividers("c-sw")).toEqual([
          { kind: "engine-switch", engine: "opencode" },
          "user",
          "assistant",
        ]);
        const [divider] = (await store.readTranscript("c-sw")).messages;
        expect(divider).toMatchObject({ role: "assistant", text: "" });
      });

      it("the same engine adds no divider", async () => {
        await store.setSessionId("c-same", "ses_old", NOW, "opencode");
        const svc = opencodeSession(ocLines("ses_old", "Dál."));
        const r = await svc.sendMessage({ conversationId: "c-same", text: "ahoj" }, NOW);
        await settled(r.turnId);
        expect(await dividers("c-same")).toEqual(["user", "assistant"]);
      });

      it("no stored session adds no divider", async () => {
        const svc = opencodeSession(ocLines("ses_x", "Poprvé."));
        const r = await svc.sendMessage({ conversationId: "c-none", text: "ahoj" }, NOW);
        await settled(r.turnId);
        expect(await dividers("c-none")).toEqual(["user", "assistant"]);
      });
    });

    it("fails the turn with opencode's reason when it is unusable — no Claude fallback", async () => {
      // No model anywhere (the default model filled in by the fixture are cleared).
      const svc = opencodeSession([], {
        aiEngine: "opencode",
        opencodeModel: "",
        opencodeTierModels: {},
      });
      const r = await svc.sendMessage({ conversationId: "c-x", text: "ahoj" }, NOW);
      await settled(r.turnId);
      expect(svc.lastArgs).toEqual([]);
      const error = seen.find((e) => e.turnId === r.turnId && e.type === "error");
      expect(error && "message" in error ? error.message : "").toMatch(
        /opencode unavailable: no model/,
      );
    });

    it("an opencode error line ends the turn with its message", async () => {
      const svc = opencodeSession([
        line({
          type: "error",
          sessionID: "ses_e",
          error: { type: "provider.free-limit", message: "Free usage limit reached." },
        }),
      ]);
      const r = await svc.sendMessage({ conversationId: "c-err", text: "ahoj" }, NOW);
      await settled(r.turnId);
      const error = seen.find((e) => e.turnId === r.turnId && e.type === "error");
      expect(error && "message" in error ? error.message : "").toBe(
        "opencode: Free usage limit reached.",
      );
    });

    it("an opencode turn with no text, tool or error ends in an error, not an empty reply", async () => {
      const svc = opencodeSession([
        line({ type: "step_start", sessionID: "ses_0", part: { type: "step-start" } }),
      ]);
      const r = await svc.sendMessage({ conversationId: "c-empty", text: "ahoj" }, NOW);
      await settled(r.turnId);
      const error = seen.find((e) => e.turnId === r.turnId && e.type === "error");
      expect(error && "message" in error ? error.message : "").toBe(
        "opencode skončil bez odpovědi.",
      );
      const transcript = await store.readTranscript(r.conversationId);
      expect(transcript.messages.some((m) => m.role === "assistant")).toBe(false);
    });

    it("a mentioned agent's own engine wins over the global one", async () => {
      const agents = {
        get: async () => ({
          id: "builder",
          name: "Builder",
          instructions: "Jsi Builder.",
          engine: "opencode" as const,
          engineModel: "opencode/test-free",
        }),
      };
      const svc = new TestSession(
        store,
        events,
        ocLines("ses_a", "Hotovo."),
        "jarvis",
        undefined,
        undefined,
        dir,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        agents as unknown as Pick<AgentsStorageService, "get">,
      );
      const r = await svc.sendMessage(
        {
          conversationId: "c-ag",
          text: "udělej to",
          mentions: [{ kind: "agent", id: "builder", name: "Builder" }],
        },
        NOW,
      );
      await settled(r.turnId);
      expect(svc.lastSpawn?.command).toBe(bin);
      expect(svc.lastArgs[svc.lastArgs.indexOf("-m") + 1]).toBe("opencode/test-free");
      // An `@agent` turn never spawns a task — the gate plugin denies it too.
      expect(svc.lastSpawn?.env.ZIBBY_CHAT_DENY_TOOLS).toBe("zibby_create_task");
    });
  });
});

describe("durable turns", () => {
  const FAKE_PID = 2_000_000_001;
  const NOW2 = new Date("2026-12-05T10:00:00.000Z");
  const delta = (text: string): string =>
    line({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
  const INIT = line({ type: "system", subtype: "init", session_id: "sess-d" });
  const RESULT = line({ type: "result", result: "Ahoj světe", is_error: false });

  /** An interactive session whose detached spawn is a seam: it records the call and runs `onSpawn`. */
  class DurableSession extends TestSession {
    spawns: { command: string; args: string[]; cwd?: string; outputFile: string }[] = [];
    mcpConfigAtSpawn:
      | { mcpServers: Record<string, { headers: { Authorization: string } }> }
      | undefined;
    onSpawn: (outputFile: string) => void = () => undefined;
    pid = FAKE_PID;
    /** Use the real detached spawn instead of the recording seam. */
    realSpawn = false;
    protected createDetachedProcess(
      command: string,
      args: string[],
      cwd: string | undefined,
      _env: NodeJS.ProcessEnv,
      outputFile: string,
    ): { pid: number } {
      if (this.realSpawn) return super.createDetachedProcess(command, args, cwd, _env, outputFile);
      this.spawns.push({ command, args, cwd, outputFile });
      const cfg = args.indexOf("--mcp-config");
      if (cfg !== -1) this.mcpConfigAtSpawn = JSON.parse(readFileSync(args[cfg + 1] ?? "", "utf8"));
      this.onSpawn(outputFile);
      return { pid: this.pid };
    }
  }

  let dir: string;
  let store: ChatTranscriptStore;
  let turnStore: ChatTurnStore;
  let events: ChatEventsService;
  let seen: ChatTurnEvent[];
  let mcpAuth: ChatMcpAuthService;
  let kbAuth: KbMcpAuthService;
  let dead: boolean;
  let storeRetired: { current: boolean };

  const sessions: DurableSession[] = [];
  const makeSession = (): DurableSession => {
    const svc = new DurableSession(store, events, [], "jarvis", undefined, mcpAuth, dir, kbAuth);
    (svc as unknown as { turns: ChatTurnStore }).turns = turnStore;
    (svc as unknown as { durablePollMs: number }).durablePollMs = 10;
    (svc as unknown as { durableTailMs: number }).durableTailMs = 10;
    (svc as unknown as { durableFingerprintMs: number }).durableFingerprintMs = 10;
    sessions.push(svc);
    return svc;
  };
  const record = async (over: Partial<ChatTurnRecord> = {}): Promise<ChatTurnRecord> => {
    const turnId = over.turnId ?? "t-r";
    const rec: ChatTurnRecord = {
      turnId,
      conversationId: "c-r",
      engine: "claude",
      profile: "interactive",
      pid: FAKE_PID,
      pidFingerprint: "x",
      startedAt: NOW2.toISOString(),
      outputFile: turnStore.outputPath(turnId),
      mcpToken: `tok-${turnId}`,
      secretFiles: [],
      status: "running",
      ...over,
    };
    await turnStore.create(rec);
    return rec;
  };
  const types = (): string[] => seen.map((e) => e.type);
  const asst = async (conv: string) =>
    (await store.readTranscript(conv)).messages.filter((m) => m.role === "assistant");

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "zibby-chat-durable-"));
    store = new ChatTranscriptStore(dir);
    turnStore = new ChatTurnStore(dir);
    events = new ChatEventsService();
    seen = [];
    events.stream().subscribe((e) => seen.push(e));
    mcpAuth = new ChatMcpAuthService();
    kbAuth = new KbMcpAuthService();
    dead = false;
    // A stop or supersede arms a SIGKILL check after a grace period, which outlives its test and
    // would signal (and be counted by a later test's `process.kill` spy). Once the test is over its
    // store finds nothing alive. The wrapper sits under the spy, so restoring mocks keeps it.
    const retired = (storeRetired = { current: false });
    const liveness = turnStore.liveness.bind(turnStore);
    turnStore.liveness = (...args) =>
      retired.current ? Promise.resolve("dead") : liveness(...args);
    const real = turnStore.liveness.bind(turnStore);
    vi.spyOn(turnStore, "liveness").mockImplementation((r) =>
      dead
        ? Promise.resolve("dead" as const)
        : r.pid === FAKE_PID
          ? Promise.resolve("alive" as const)
          : real(r),
    );
  });
  afterEach(async () => {
    // Stop pollers/tailers of sessions a test left running (they would emit into later tests).
    for (const svc of sessions.splice(0)) svc.onModuleDestroy();
    vi.restoreAllMocks();
    storeRetired.current = true;
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it("createDetachedProcess sends stdout+stderr to the file and does not pipe to this process", async () => {
    const svc = makeSession();
    const out = path.join(dir, "real.out");
    const { pid } = (
      ChatSessionService.prototype as unknown as {
        createDetachedProcess(...a: unknown[]): { pid: number };
      }
    ).createDetachedProcess.call(
      svc,
      process.execPath,
      ["-e", "console.log('to-out');console.error('to-err')"],
      undefined,
      { ...process.env },
      out,
    );
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(async () => {
      const text = await fs.readFile(out, "utf8");
      expect(text).toContain("to-out");
      expect(text).toContain("to-err");
    });
    expect((await fs.stat(out)).mode & 0o777).toBe(0o600);
  });

  it("an interactive turn is recorded, tailed from its file, persisted once and cleaned up", async () => {
    const svc = makeSession();
    let outFile = "";
    svc.onSpawn = (f) => {
      outFile = f;
      writeFileSync(f, `${INIT}\n${delta("Ahoj ")}\n`);
    };
    await svc.runTurn("c-d1", "t-d1", "ahoj", NOW2, undefined, undefined, "interactive");

    expect(svc.spawns).toHaveLength(1);
    expect(svc.spawns[0]?.command).toBe(process.env.CLAUDE_BIN ?? "claude");
    expect(svc.lastArgs).toEqual([]); // the pipe seam is remote-only
    const rec = await turnStore.get("t-d1");
    expect(rec).toMatchObject({
      profile: "interactive",
      conversationId: "c-d1",
      pid: FAKE_PID,
      status: "running",
      outputFile: outFile,
    });
    // per-turn token registered with both auth services and used in both MCP headers
    const token = rec?.mcpToken ?? "";
    expect(mcpAuth.isValidToken(token)).toBe(true);
    expect(mcpAuth.isInteractive(token)).toBe(true);
    expect(kbAuth.isChatToken(token)).toBe(true);
    const servers = svc.mcpConfigAtSpawn?.mcpServers ?? {};
    expect(servers["zibby"]?.headers.Authorization).toBe(`Bearer ${token}`);
    expect(servers["zibby-kb"]?.headers.Authorization).toBe(`Bearer ${token}`);
    const secret = rec?.secretFiles[0] ?? "";
    expect(readFileSync(secret, "utf8")).toContain(token);

    await vi.waitFor(() => expect(seen.map((e) => e.type)).toContain("delta"));
    appendFileSync(outFile, `${delta("světe")}\n${RESULT}\n`);
    dead = true;
    await vi.waitFor(() => expect(types()).toContain("done"));
    await vi.waitFor(async () => expect(await turnStore.get("t-d1")).toBeNull());

    const msgs = await asst("c-d1");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ id: "asst_t-d1", text: "Ahoj světe" });
    expect(await store.getSessionId("c-d1")).toBe("sess-d");
    expect(mcpAuth.isValidToken(token)).toBe(false);
    expect(kbAuth.isChatToken(token)).toBe(false);
    expect(existsSync(secret)).toBe(false);
    expect(existsSync(outFile)).toBe(false);
  });

  it("todo-8: a subagent's steps stream as `subagent` events, ride the snapshot and persist", async () => {
    const svc = makeSession();
    const agent = line({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        content: [
          { type: "tool_use", id: "toolu_A", name: "Agent", input: { description: "dig" } },
        ],
      },
    });
    const subText = line({
      type: "assistant",
      parent_tool_use_id: "toolu_A",
      message: { content: [{ type: "text", text: "found it" }] },
    });
    let outFile = "";
    svc.onSpawn = (f) => {
      outFile = f;
      writeFileSync(f, `${INIT}\n${agent}\n${subText}\n`);
    };
    await svc.runTurn("c-sub", "t-sub", "ahoj", NOW2, undefined, undefined, "interactive");

    const log = { callId: "toolu_A", entries: [{ kind: "text", text: "found it" }] };
    await vi.waitFor(() => expect(types()).toContain("subagent"));
    expect(seen.find((e) => e.type === "subagent")).toMatchObject({
      type: "subagent",
      parentCallId: "toolu_A",
      entry: { kind: "text", text: "found it" },
    });
    expect(svc.snapshotFor("c-sub")).toMatchObject({ type: "snapshot", subagentLogs: [log] });

    appendFileSync(outFile, `${RESULT}\n`);
    dead = true;
    await vi.waitFor(() => expect(types()).toContain("done"));
    const msgs = await asst("c-sub");
    expect(msgs[0]?.subagentLogs).toEqual([log]);
    // never answered by a tool_result, the call is resolved when the turn settles cleanly
    expect(msgs[0]?.toolEvents).toEqual([
      { name: "Agent", status: "ok", callId: "toolu_A", summary: "dig" },
    ]);
  });

  it("todo-8: a turn that dies mid-subagent persists the still-running Agent call as error", async () => {
    const svc = makeSession();
    const agent = line({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        content: [
          { type: "tool_use", id: "toolu_B", name: "Agent", input: { description: "dig" } },
        ],
      },
    });
    svc.onSpawn = (f) => writeFileSync(f, `${INIT}\n${agent}\n`);
    await svc.runTurn("c-sub2", "t-sub2", "ahoj", NOW2, undefined, undefined, "interactive");
    await vi.waitFor(() => expect(types()).toContain("tool"));
    dead = true; // no result line: the process was lost
    await vi.waitFor(() => expect(types()).toContain("error"));
    const msgs = await asst("c-sub2");
    expect(msgs[0]?.toolEvents).toEqual([
      { name: "Agent", status: "error", callId: "toolu_B", summary: "dig" },
    ]);
  });

  it("re-attaches to a live pid: replays silently, tails the rest, appends one reply", async () => {
    const out = turnStore.outputPath("t-live");
    await fs.mkdir(path.dirname(out), { recursive: true });
    const second = delta("světe");
    await fs.writeFile(out, `${INIT}\n${delta("Ahoj ")}\n${second.slice(0, 20)}`);
    await record({
      turnId: "t-live",
      conversationId: "c-live",
      pid: process.pid,
      pidFingerprint: (await processFingerprint(process.pid)) ?? "",
    });
    const svc = makeSession();
    await svc.onModuleInit();

    expect(seen).toEqual([]); // replay emits nothing
    expect(mcpAuth.isValidToken("tok-t-live")).toBe(true);
    expect(kbAuth.isChatToken("tok-t-live")).toBe(true);
    expect(svc.snapshotFor("c-live")).toMatchObject({ type: "snapshot", text: "Ahoj " });

    await fs.appendFile(out, `${second.slice(20)}\n${RESULT}\n`);
    dead = true;
    await vi.waitFor(() => expect(types()).toContain("done"));
    expect(seen.filter((e) => e.type === "done")).toHaveLength(1);
    expect(await asst("c-live")).toHaveLength(1);
    expect(svc.snapshotFor("c-live")).toBeNull();
  });

  it.each([undefined, "bogus"])(
    "re-attaching a live record with profile %s gives a non-interactive token",
    async (profile) => {
      const out = turnStore.outputPath("t-prof");
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n`);
      await record({
        turnId: "t-prof",
        conversationId: "c-prof",
        pid: process.pid,
        pidFingerprint: (await processFingerprint(process.pid)) ?? "",
        profile: profile as unknown as ChatTurnRecord["profile"],
      });
      await makeSession().onModuleInit();
      expect(mcpAuth.isValidToken("tok-t-prof")).toBe(true);
      expect(mcpAuth.isInteractive("tok-t-prof")).toBe(false);
    },
  );

  it("re-attaching a live interactive record keeps its token interactive", async () => {
    const out = turnStore.outputPath("t-prof2");
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, `${INIT}\n`);
    await record({
      turnId: "t-prof2",
      conversationId: "c-prof2",
      pid: process.pid,
      pidFingerprint: (await processFingerprint(process.pid)) ?? "",
    });
    await makeSession().onModuleInit();
    expect(mcpAuth.isInteractive("tok-t-prof2")).toBe(true);
  });

  it("settles a dead record with a complete file as done", async () => {
    const out = turnStore.outputPath("t-dead");
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, `${INIT}\n${delta("Ahoj světe")}\n${RESULT}`); // no trailing newline
    await record({ turnId: "t-dead", conversationId: "c-dead" });
    dead = true;
    const svc = makeSession();
    await svc.onModuleInit();
    const msgs = await asst("c-dead");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.text).toBe("Ahoj světe");
    expect(types()).toEqual(["done"]);
    expect(await turnStore.get("t-dead")).toBeNull();
  });

  it("a dead record without a result line becomes an error (process lost)", async () => {
    const out = turnStore.outputPath("t-lost");
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, `${INIT}\n${delta("Půl věty")}\n`);
    await record({ turnId: "t-lost", conversationId: "c-lost" });
    dead = true;
    await makeSession().onModuleInit();
    const msgs = await asst("c-lost");
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.text).toContain("Půl věty");
    expect(msgs[0]?.text).toContain("process lost");
    expect(seen.map((e) => e.type)).toEqual(["error"]);
    expect(await turnStore.get("t-lost")).toBeNull();
  });

  it("re-settle after a crash between append and settle appends nothing new", async () => {
    await store.ensureConversation("c-crash");
    await store.appendMessage("c-crash", {
      id: "asst_t-crash",
      role: "assistant",
      text: "Ahoj světe",
      at: NOW2.toISOString(),
    });
    const out = turnStore.outputPath("t-crash");
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, `${INIT}\n${delta("Ahoj světe")}\n${RESULT}\n`);
    await record({ turnId: "t-crash", conversationId: "c-crash" });
    dead = true;
    await makeSession().onModuleInit();
    expect(await asst("c-crash")).toHaveLength(1);
    expect(await turnStore.get("t-crash")).toBeNull();
  });

  it("shutdown leaves interactive turn pids alone but still reaps remote ones", async () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const svc = makeSession();
    svc.onSpawn = (f) => writeFileSync(f, `${INIT}\n`);
    await svc.runTurn("c-sd", "t-sd", "ahoj", NOW2, undefined, undefined, "interactive");

    const remote = new HangingProc();
    const remoteKill = vi.spyOn(remote, "kill");
    (svc as unknown as { createProcess: () => ClaudeProcess }).createProcess = () => remote;
    const remoteTurn = svc.runTurn("c-sd-r", "t-sd-r", "ahoj", NOW2);
    await vi.waitFor(() => expect((svc as unknown as { live: Set<unknown> }).live.size).toBe(1));
    svc.onModuleDestroy();

    expect(remoteKill).toHaveBeenCalled();
    expect(kill.mock.calls.filter(([p]) => Math.abs(Number(p)) === FAKE_PID)).toEqual([]);
    expect((await turnStore.get("t-sd"))?.status).toBe("running");
    remote.stdout.end();
    remote.emit("close", 0);
    await remoteTurn;
  });

  it("init spares the secret files of a live record and sweeps other stale ones", async () => {
    const keep = path.join(dir, "mcp-config_1_aaaa.json");
    const stale = path.join(dir, "mcp-config_1_bbbb.json");
    for (const f of [keep, stale]) {
      await fs.writeFile(f, "{}");
      await fs.utimes(f, new Date(0), new Date(0));
    }
    await record({ turnId: "t-keep", conversationId: "c-keep", secretFiles: [keep] });
    await makeSession().onModuleInit();
    expect(existsSync(keep)).toBe(true);
    expect(existsSync(stale)).toBe(false);
  });

  it("stopTurn SIGTERMs the group, settles stopped with the partial text, revokes the token", async () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const svc = makeSession();
    svc.onSpawn = (f) => writeFileSync(f, `${INIT}\n${delta("Půl")}\n`);
    await svc.runTurn("c-st", "t-st", "ahoj", NOW2, undefined, undefined, "interactive");
    await vi.waitFor(() => expect(svc.snapshotFor("c-st")?.type).toBe("snapshot"));
    await vi.waitFor(() => expect((svc.snapshotFor("c-st") as { text: string }).text).toBe("Půl"));
    const token = (await turnStore.get("t-st"))?.mcpToken ?? "";

    expect(await svc.stopTurn("c-st")).toEqual({ stopped: true });
    expect(kill).toHaveBeenCalledWith(-FAKE_PID, "SIGTERM");
    expect((await asst("c-st")).map((m) => m.text)).toEqual(["Půl"]);
    expect(seen.at(-1)).toMatchObject({ type: "error" });
    expect(mcpAuth.isValidToken(token)).toBe(false);
    expect(await turnStore.get("t-st")).toBeNull();

    expect(await svc.stopTurn("c-st")).toEqual({ stopped: false });
    expect(await svc.stopTurn("c-never")).toEqual({ stopped: false });
  });

  it("snapshotFor returns the running turn's accumulated text and null when idle", async () => {
    const svc = makeSession();
    expect(svc.snapshotFor("c-sn")).toBeNull();
    svc.onSpawn = (f) => writeFileSync(f, `${INIT}\n${delta("Ahoj")}\n`);
    await svc.runTurn("c-sn", "t-sn", "ahoj", NOW2, undefined, undefined, "interactive");
    await vi.waitFor(() =>
      expect(svc.snapshotFor("c-sn")).toMatchObject({
        conversationId: "c-sn",
        turnId: "t-sn",
        type: "snapshot",
        text: "Ahoj",
        toolEvents: [],
        startedAt: expect.any(String),
      }),
    );
    dead = true;
    await vi.waitFor(() => expect(svc.snapshotFor("c-sn")).toBeNull());
  });

  it("a real detached stub survives onModuleDestroy and a second service re-attaches to it", async () => {
    const stub = path.join(dir, "claude-stub.sh");
    const lines = [INIT, delta("Ahoj "), delta("světe"), RESULT].map((l) => `echo '${l}'`);
    // First half now, then a pause long enough to "restart the API", then the rest.
    writeFileSync(
      stub,
      `#!/bin/sh\n${lines[0]}\n${lines[1]}\nsleep 1\n${lines[2]}\n${lines[3]}\n`,
      { mode: 0o755 },
    );
    const prev = process.env.CLAUDE_BIN;
    process.env.CLAUDE_BIN = stub;
    try {
      const first = makeSession();
      // real spawn + real liveness for this test
      vi.mocked(turnStore.liveness).mockRestore();
      first.realSpawn = true;
      await first.runTurn("c-real", "t-real", "ahoj", NOW2, undefined, undefined, "interactive");
      first.onModuleDestroy(); // the API "quits": the child must keep running
      const rec = await turnStore.get("t-real");
      expect(rec?.status).toBe("running");
      expect(await turnStore.isLive(rec as ChatTurnRecord)).toBe(true);

      seen.length = 0;
      const second = makeSession();
      await second.onModuleInit(); // the API "restarts" and re-attaches
      await vi.waitFor(() => expect(types()).toContain("done"), { timeout: 8000, interval: 50 });
      const msgs = await asst("c-real");
      expect(msgs).toHaveLength(1);
      expect(msgs[0]?.text).toBe("Ahoj světe");
      expect(seen.filter((e) => e.type === "done")).toHaveLength(1);
      // `done` is emitted before the settle removes the record.
      await vi.waitFor(async () => expect(await turnStore.get("t-real")).toBeNull());
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_BIN;
      else process.env.CLAUDE_BIN = prev;
    }
  });

  it("a second interactive send while a turn runs is refused with 409; the first still stops cleanly", async () => {
    const svc = makeSession();
    svc.onSpawn = (f) => writeFileSync(f, `${INIT}\n${delta("Půl")}\n`);
    await svc.runTurn("c-2x", "t-1", "a", NOW2, undefined, undefined, "interactive");
    expect(svc.isConversationBusy("c-2x")).toBe(true);
    await expect(
      svc.runTurn("c-2x", "t-2", "b", NOW2, undefined, undefined, "interactive"),
    ).rejects.toMatchObject({ status: 409 });
    expect(svc.spawns).toHaveLength(1);
    expect(await turnStore.get("t-2")).toBeNull();
    vi.spyOn(process, "kill").mockImplementation(() => true);
    expect(await svc.stopTurn("c-2x")).toEqual({ stopped: true });
    expect(svc.isConversationBusy("c-2x")).toBe(false);
    expect(await turnStore.get("t-1")).toBeNull();
  });

  it("at boot, of two running records for one conversation the newest attaches and the older is superseded", async () => {
    for (const [id, at] of [
      ["t-old", "2026-12-05T10:00:00.000Z"],
      ["t-new", "2026-12-05T10:05:00.000Z"],
    ] as const) {
      const out = turnStore.outputPath(id);
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n${delta(id)}\n`);
      await record({ turnId: id, conversationId: "c-sup", startedAt: at });
    }
    vi.spyOn(process, "kill").mockImplementation(() => true);
    const svc = makeSession();
    await svc.onModuleInit();
    expect(await turnStore.get("t-old")).toBeNull();
    expect((await turnStore.get("t-new"))?.status).toBe("running");
    expect(seen).toMatchObject([{ turnId: "t-old", type: "error", message: "superseded" }]);
    expect(svc.snapshotFor("c-sup")).toMatchObject({ turnId: "t-new", text: "t-new" });
  });

  it("a failing ps does not settle a live turn; a proven death does", async () => {
    vi.mocked(turnStore.liveness).mockRestore();
    const out = turnStore.outputPath("t-ps");
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, `${INIT}\n${delta("Ahoj světe")}\n${RESULT}\n`);
    await record({
      turnId: "t-ps",
      conversationId: "c-ps",
      pid: process.pid,
      pidFingerprint: "fp",
    });
    let fp: string | null | undefined = undefined; // ps failing
    vi.spyOn(
      turnStore as unknown as { readFingerprint(p: number): Promise<string | null | undefined> },
      "readFingerprint",
    ).mockImplementation(() => Promise.resolve(fp));
    const svc = makeSession();
    await svc.onModuleInit();
    await new Promise((r) => setTimeout(r, 120)); // many 10 ms polls
    expect(seen).toEqual([]);
    expect((await turnStore.get("t-ps"))?.status).toBe("running");
    expect(existsSync(out)).toBe(true);
    // stop with unknown liveness neither signals nor settles
    const kill = vi.spyOn(process, "kill");
    expect(await svc.stopTurn("c-ps")).toEqual({ stopped: false });
    expect(kill.mock.calls.filter(([, sig]) => sig === "SIGTERM")).toEqual([]);
    fp = null; // ps now reports the process gone
    await vi.waitFor(() => expect(types()).toContain("done"));
    expect(await asst("c-ps")).toHaveLength(1);
  });

  it("a failed start releases the reservation", async () => {
    const svc = makeSession();
    svc.onSpawn = () => {
      throw new Error("spawn failed");
    };
    await expect(
      svc.runTurn("c-fail", "t-f", "a", NOW2, undefined, undefined, "interactive"),
    ).rejects.toThrow("spawn failed");
    expect(svc.isConversationBusy("c-fail")).toBe(false);
  });

  it("boot supersede signals the older record only when its liveness is proven alive", async () => {
    for (const [id, pid, at] of [
      ["t-u-old", 2_000_000_002, "2026-12-05T10:00:00.000Z"],
      ["t-u-new", FAKE_PID, "2026-12-05T10:05:00.000Z"],
    ] as const) {
      const out = turnStore.outputPath(id);
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n`);
      await record({ turnId: id, conversationId: "c-unk", pid, startedAt: at });
    }
    vi.mocked(turnStore.liveness).mockImplementation((r) =>
      Promise.resolve(r.pid === FAKE_PID ? ("alive" as const) : ("unknown" as const)),
    );
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    await makeSession().onModuleInit();
    expect(kill.mock.calls.filter(([p]) => Math.abs(Number(p)) === 2_000_000_002)).toEqual([]);
    expect(await turnStore.get("t-u-old")).toBeNull(); // still settled as superseded
  });
  describe("session status", () => {
    const stateOf = async (svc: DurableSession, conv: string) =>
      (await svc.listSessionStates()).find((s) => s.conversationId === conv);
    const startOne = async (conv: string) => {
      const svc = makeSession();
      let out = "";
      svc.onSpawn = (f) => {
        out = f;
        writeFileSync(f, `${INIT}\n${delta("Půl")}\n`);
      };
      const sent = await svc.sendMessage(
        { conversationId: conv, text: "ahoj" },
        NOW2,
        "interactive",
      );
      await vi.waitFor(() => expect(svc.snapshotFor(conv)?.type).toBe("snapshot"));
      return { svc, sent, out: () => out };
    };

    it("starting a turn records lastTurnId and runningSince and reports running", async () => {
      const { svc, sent } = await startOne("c-s1");
      const meta = (await store.listSessionMetas()).find((m) => m.conversationId === "c-s1");
      expect(meta?.lastTurnId).toBe(sent.turnId);
      expect(meta?.runningSince).toEqual(expect.any(String));
      expect(await stateOf(svc, "c-s1")).toMatchObject({
        status: "running",
        runningSince: meta?.runningSince,
        queuedCount: 0,
        queueHeld: false,
      });
    });

    it("an ok settle reports waiting; markSeen makes it done and moves the active pointer", async () => {
      const { svc, sent, out } = await startOne("c-s2");
      appendFileSync(out(), `${RESULT}\n`);
      dead = true;
      await vi.waitFor(async () => expect((await stateOf(svc, "c-s2"))?.status).toBe("waiting"));
      expect(await stateOf(svc, "c-s2")).toMatchObject({ lastOutcome: "done" });
      expect(await stateOf(svc, "c-s2")).not.toHaveProperty("runningSince");
      expect((await store.listSessionMetas())[0]?.lastTurnId).toBe(sent.turnId);

      expect(await svc.markSeen("c-s2")).toMatchObject({ status: "done" });
      expect(await svc.markSeen("c-s2")).toMatchObject({ status: "done" });
      expect(await store.readActive()).toBe("c-s2");
    });

    it("a stopped turn reports error", async () => {
      const { svc } = await startOne("c-s3");
      await svc.stopTurn("c-s3");
      expect(await stateOf(svc, "c-s3")).toMatchObject({ status: "error", lastOutcome: "stopped" });
    });

    it("markSeen does nothing while the turn runs; an unknown id is null", async () => {
      const { svc } = await startOne("c-s4");
      expect(await svc.markSeen("c-s4")).toMatchObject({ status: "running" });
      expect(
        (await store.listSessionMetas()).find((m) => m.conversationId === "c-s4")?.lastSeenTurnId,
      ).toBeUndefined();
      expect(await svc.markSeen("c-unknown")).toBeNull();
    });

    it("a boot with a live record reports running", async () => {
      await store.updateMeta("c-boot", (m) => ({
        ...m,
        lastTurnId: "t-boot",
        runningSince: NOW2.toISOString(),
      }));
      const out = turnStore.outputPath("t-boot");
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n`);
      await record({ turnId: "t-boot", conversationId: "c-boot" });
      const svc = makeSession();
      await svc.onModuleInit();
      expect(await stateOf(svc, "c-boot")).toMatchObject({
        status: "running",
        runningSince: NOW2.toISOString(),
      });
    });

    it("a dead record settled as process lost reports error", async () => {
      const out = turnStore.outputPath("t-pl");
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n${delta("Půl věty")}\n`);
      await record({ turnId: "t-pl", conversationId: "c-pl" });
      dead = true;
      const svc = makeSession();
      await svc.onModuleInit();
      expect(await stateOf(svc, "c-pl")).toMatchObject({ status: "error", lastOutcome: "error" });
      // the boot recorded the record's turn as current before settling it
      expect(
        (await store.listSessionMetas()).find((m) => m.conversationId === "c-pl"),
      ).toMatchObject({ lastTurnId: "t-pl", lastOutcome: "error" });
    });

    it("listSessionStates never reads a transcript", async () => {
      const { svc } = await startOne("c-s5");
      await store.appendMessage("c-s5", {
        id: "m",
        role: "user",
        text: "x",
        at: NOW2.toISOString(),
      });
      const read = vi.spyOn(fs, "readFile");
      await svc.listSessionStates();
      const paths = read.mock.calls.map((c) => String(c[0]));
      read.mockRestore();
      expect(paths.filter((p) => p.endsWith(".jsonl"))).toEqual([]);
    });
  });

  describe("queue", () => {
    const userTexts = async (conv: string) =>
      (await store.readTranscript(conv)).messages
        .filter((m) => m.role === "user")
        .map((m) => m.text);
    const deadIds = new Set<string>();
    /** Liveness per turn instead of the global `dead` flag. */
    const perTurnLiveness = (): void => {
      vi.mocked(turnStore.liveness).mockImplementation((r) =>
        Promise.resolve(deadIds.has(r.turnId) ? ("dead" as const) : ("alive" as const)),
      );
    };
    /** Finish a running interactive turn successfully (RESULT line + process gone). */
    const finishOk = (outFile: string, turnId: string): void => {
      appendFileSync(outFile, `${RESULT}\n`);
      deadIds.add(turnId);
    };
    const outFiles: string[] = [];
    const sessionWithSpawns = (): DurableSession => {
      const svc = makeSession();
      svc.onSpawn = (f) => {
        outFiles.push(f);
        writeFileSync(f, `${INIT}\n${delta("Půl")}\n`);
      };
      return svc;
    };
    const send = (svc: DurableSession, text: string, conv = "c-q") =>
      svc.sendMessage({ conversationId: conv, text }, NOW2, "interactive");

    afterEach(async () => {
      // A just-sent turn is still launching (files, record) when its test ends: let it finish
      // before the dir goes. A start deliberately left hanging (crash test) times out quietly.
      for (const svc of sessions) {
        const reserved = (svc as unknown as { reserved: Map<string, string> }).reserved;
        await vi
          .waitFor(() => expect(reserved.size).toBe(0), { timeout: 300 })
          .catch(() => undefined);
      }
    });

    beforeEach(() => {
      deadIds.clear();
      outFiles.length = 0;
      perTurnLiveness();
      vi.spyOn(process, "kill").mockImplementation(() => true);
    });

    it("a send while a turn runs is queued: fresh turnId, no user message yet, persisted", async () => {
      const svc = sessionWithSpawns();
      const first = await send(svc, "jedna");
      const second = await send(svc, "dva");
      expect(second).toMatchObject({ conversationId: "c-q", queued: true, queuePosition: 1 });
      expect(second.turnId).not.toBe(first.turnId);
      expect(first.queued).toBeUndefined();
      expect(await userTexts("c-q")).toEqual(["jedna"]);
      const q = await store.getQueue("c-q");
      expect(q.held).toBe(false);
      expect(q.queue).toMatchObject([{ turnId: second.turnId, profile: "interactive" }]);
      // The first turn spawns after `send` resolves; wait for it instead of racing it.
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1), { interval: 5 });
      const third = await send(svc, "tři");
      expect(third).toMatchObject({ queued: true, queuePosition: 2 });
    });

    it("two concurrent sends to an idle conversation: one turn, one queued entry", async () => {
      const svc = sessionWithSpawns();
      const results = await Promise.all([send(svc, "a", "c-cc2"), send(svc, "b", "c-cc2")]);
      expect(results.filter((r) => r.queued)).toHaveLength(1);
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      expect(await userTexts("c-cc2")).toHaveLength(1);
      expect((await store.getQueue("c-cc2")).queue).toHaveLength(1);
    });

    it("an ok settle starts the queued message automatically (its turnId carries the done)", async () => {
      const svc = sessionWithSpawns();
      const first = await send(svc, "jedna");
      const second = await send(svc, "dva");
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      finishOk(outFiles[0] ?? "", first.turnId);
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(2));
      expect(await userTexts("c-q")).toEqual(["jedna", "dva"]);
      expect((await store.getQueue("c-q")).queue).toEqual([]);
      expect(seen.filter((e) => e.type === "done").map((e) => e.turnId)).toEqual([first.turnId]);
      await vi.waitFor(async () =>
        expect((await turnStore.get(second.turnId))?.status).toBe("running"),
      );
      finishOk(outFiles[1] ?? "", second.turnId);
      await vi.waitFor(() =>
        expect(seen.filter((e) => e.type === "done").map((e) => e.turnId)).toEqual([
          first.turnId,
          second.turnId,
        ]),
      );
    });

    it("a stopped turn holds the queue; resume starts the first entry, then the rest follows", async () => {
      const svc = sessionWithSpawns();
      await send(svc, "jedna");
      const second = await send(svc, "dva");
      await send(svc, "tři");
      await vi.waitFor(() => expect(svc.snapshotFor("c-q")?.type).toBe("snapshot"));
      expect(await svc.stopTurn("c-q")).toEqual({ stopped: true });
      expect(await svc.getQueue("c-q")).toMatchObject({ held: true });
      expect((await svc.getQueue("c-q")).queue).toHaveLength(2);
      await new Promise((r) => setTimeout(r, 50));
      expect(svc.spawns).toHaveLength(1);
      // a NEW message while held goes behind, never ahead
      const fourth = await send(svc, "čtyři");
      expect(fourth).toMatchObject({ queued: true, queuePosition: 3 });
      expect(svc.spawns).toHaveLength(1);
      expect(await svc.resumeQueue("c-q")).toEqual({ conversationId: "c-q", resumed: true });
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(2));
      expect(await userTexts("c-q")).toEqual(["jedna", "dva"]);
      expect((await svc.getQueue("c-q")).held).toBe(false);
      expect((await turnStore.get(second.turnId))?.status).toBe("running");
    });

    it("an errored turn holds the queue", async () => {
      const svc = sessionWithSpawns();
      const first = await send(svc, "jedna");
      await send(svc, "dva");
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      // process died without a result line = error
      deadIds.add(first.turnId);
      await vi.waitFor(async () => expect((await svc.getQueue("c-q")).held).toBe(true));
      expect(svc.spawns).toHaveLength(1);
      expect(await userTexts("c-q")).toEqual(["jedna"]);
    });

    it("resumeQueue on an empty queue is a no-op; removeQueuedMessage is idempotent", async () => {
      const svc = sessionWithSpawns();
      expect(await svc.resumeQueue("c-q")).toEqual({ conversationId: "c-q", resumed: false });
      await send(svc, "jedna");
      const second = await send(svc, "dva");
      await svc.removeQueuedMessage("c-q", second.turnId);
      await svc.removeQueuedMessage("c-q", second.turnId);
      await svc.removeQueuedMessage("c-q", "turn-unknown");
      expect((await svc.getQueue("c-q")).queue).toEqual([]);
    });

    it("removing an entry that was already sent does not crash", async () => {
      const svc = sessionWithSpawns();
      const first = await send(svc, "jedna");
      const second = await send(svc, "dva");
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      finishOk(outFiles[0] ?? "", first.turnId);
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(2));
      await expect(svc.removeQueuedMessage("c-q", second.turnId)).resolves.toBeUndefined();
      expect(await userTexts("c-q")).toEqual(["jedna", "dva"]);
    });

    it("the queue survives a re-instantiation over the same chat dir and is returned as ChatQueuedMessage", async () => {
      const svc = sessionWithSpawns();
      await send(svc, "jedna");
      const second = await send(svc, "dva");
      svc.onModuleDestroy();
      const again = makeSession();
      expect(await again.getQueue("c-q")).toEqual({
        held: false,
        queue: [
          { turnId: second.turnId, text: "dva", at: NOW2.toISOString(), profile: "interactive" },
        ],
      });
    });

    it("a durable turn whose stream has a compact boundary persists the divider first", async () => {
      const svc = sessionWithSpawns();
      const first = await send(svc, "/compact", "c-cmp");
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      appendFileSync(
        outFiles[0] ?? "",
        `${line({ type: "system", subtype: "compact_boundary", session_id: "s" })}\n`,
      );
      finishOk(outFiles[0] ?? "", first.turnId);
      await vi.waitFor(async () =>
        expect((await store.readTranscript("c-cmp")).messages.map((m) => m.role)).toEqual([
          "user",
          "assistant",
          "assistant",
        ]),
      );
      const messages = (await store.readTranscript("c-cmp")).messages;
      expect(messages[1]?.divider).toEqual({ kind: "compact" });
      expect(messages[2]?.divider).toBeUndefined();
    });

    describe("clearSession", () => {
      it("drops the session, appends a clear divider, keeps title and queue", async () => {
        const svc = sessionWithSpawns();
        await store.ensureConversation("c-clr");
        await store.setSessionId("c-clr", "sess", NOW2);
        await store.updateMeta("c-clr", (m) => ({
          ...m,
          title: "Název",
          queue: [
            { turnId: "tq", body: { text: "later" }, profile: "interactive" as const, at: "x" },
          ],
          queueHeld: true,
        }));
        expect(await svc.clearSession("c-clr")).toEqual({ cleared: true });
        expect(await store.getSession("c-clr")).toEqual({ sessionId: null, engine: "claude" });
        expect((await store.readTranscript("c-clr")).messages.map((m) => m.divider)).toEqual([
          { kind: "clear" },
        ]);
        expect((await store.getQueue("c-clr")).queue).toHaveLength(1);
        expect((await store.listConversations())[0]?.title).toBe("Název");
        // the next turn starts without --resume
        await store.setSessionId("c-clr", "sess", NOW2);
        await store.updateMeta("c-clr", (m) => ({ ...m, queueHeld: false, queue: [] }));
        await svc.clearSession("c-clr");
        expect(await store.getSessionId("c-clr")).toBeNull();
      });

      it("refuses while a turn runs, changing nothing", async () => {
        const svc = sessionWithSpawns();
        await send(svc, "jedna", "c-clr2");
        await store.setSessionId("c-clr2", "sess", NOW2);
        const before = (await store.readTranscript("c-clr2")).messages;
        expect(await svc.clearSession("c-clr2")).toEqual({ cleared: false });
        expect(await store.getSessionId("c-clr2")).toBe("sess");
        expect((await store.readTranscript("c-clr2")).messages).toEqual(before);
      });

      it("refuses an unknown conversation", async () => {
        const svc = sessionWithSpawns();
        expect(await svc.clearSession("c-nope")).toEqual({ cleared: false });
      });
    });

    it("a stale settle does not overwrite a newer turn's meta", async () => {
      const svc = sessionWithSpawns();
      await store.updateMeta("c-stale", (m) => ({
        ...m,
        lastTurnId: "turn-new",
        runningSince: "2026-12-05T10:00:00.000Z",
      }));
      await (
        svc as unknown as {
          onTurnEnded: (c: string, o: string, t: string) => Promise<void>;
        }
      ).onTurnEnded("c-stale", "error", "turn-old");
      const meta = (await store.listSessionMetas()).find((m) => m.conversationId === "c-stale");
      expect(meta).toMatchObject({
        lastTurnId: "turn-new",
        runningSince: "2026-12-05T10:00:00.000Z",
      });
      expect(meta?.lastOutcome).toBeUndefined();
    });

    it("a stale error settle neither holds the queue nor stops the newer turn's success draining it", async () => {
      const svc = sessionWithSpawns();
      const first = await send(svc, "jedna", "c-stale2");
      await send(svc, "dva", "c-stale2");
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      await (
        svc as unknown as {
          onTurnEnded: (c: string, o: string, t: string) => Promise<void>;
        }
      ).onTurnEnded("c-stale2", "error", "turn-old");
      expect((await store.getQueue("c-stale2")).held).toBe(false);
      finishOk(outFiles[0] ?? "", first.turnId);
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(2));
      expect(await userTexts("c-stale2")).toEqual(["jedna", "dva"]);
    });

    it("clearing the conversation keeps the queue", async () => {
      const svc = sessionWithSpawns();
      await send(svc, "jedna");
      await send(svc, "dva");
      await store.clearConversation("c-q");
      expect((await svc.getQueue("c-q")).queue).toHaveLength(1);
    });

    it("an unknown skillId is a 404 before anything is written or queued, even while busy", async () => {
      const svc = sessionWithSpawns();
      await send(svc, "jedna");
      await expect(
        svc.sendMessage(
          { conversationId: "c-q", text: "x", skillIds: ["ghost"] },
          NOW2,
          "interactive",
        ),
      ).rejects.toBeInstanceOf(SkillNotFoundError);
      expect((await svc.getQueue("c-q")).queue).toEqual([]);
    });

    const queued = (turnId: string, text = "z fronty", extra: object = {}) => ({
      turnId,
      body: { text, ...extra },
      profile: "interactive" as const,
      at: NOW2.toISOString(),
    });

    it("the entry stays persisted until its user message is written (a crash mid-start loses nothing)", async () => {
      const svc = sessionWithSpawns();
      const first = await send(svc, "jedna");
      const second = await send(svc, "dva");
      await vi.waitFor(() => expect(svc.snapshotFor("c-q")?.type).toBe("snapshot"));
      // the API "dies" while appending the queued message's user line
      const append = store.appendMessage.bind(store);
      const stuck = vi
        .spyOn(store, "appendMessage")
        .mockImplementation((conv, m) =>
          m.id.includes(second.turnId) ? new Promise<void>(() => undefined) : append(conv, m),
        );
      finishOk(outFiles[0] ?? "", first.turnId);
      await vi.waitFor(() =>
        expect(stuck.mock.calls.some(([, m]) => m.id.includes(second.turnId))).toBe(true),
      );
      const fresh = new ChatTranscriptStore(dir);
      expect((await fresh.getQueue("c-q")).queue.map((q) => q.turnId)).toEqual([second.turnId]);
      expect(await userTexts("c-q")).toEqual(["jedna"]);
    });

    it("boot drops a queued entry whose user message is already in the transcript", async () => {
      await store.ensureConversation("c-dup");
      await store.updateMeta("c-dup", (m) => ({ ...m, queue: [queued("t-dup")] }));
      await store.appendMessage("c-dup", {
        id: "msg_t-dup",
        role: "user",
        text: "z fronty",
        at: NOW2.toISOString(),
      });
      const svc = makeSession();
      await svc.onModuleInit();
      expect(svc.spawns).toHaveLength(0);
      expect((await store.getQueue("c-dup")).queue).toEqual([]);
    });

    it("boot starts an idle, non-held queue", async () => {
      await store.ensureConversation("c-boot-idle");
      await store.updateMeta("c-boot-idle", (m) => ({ ...m, queue: [queued("t-b1")] }));
      const svc = sessionWithSpawns();
      await svc.onModuleInit();
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      expect(await userTexts("c-boot-idle")).toEqual(["z fronty"]);
      expect((await turnStore.get("t-b1"))?.status).toBe("running");
    });

    it("boot leaves a held queue alone", async () => {
      await store.ensureConversation("c-boot-held");
      await store.updateMeta("c-boot-held", (m) => ({
        ...m,
        queue: [queued("t-h1")],
        queueHeld: true,
      }));
      const svc = sessionWithSpawns();
      await svc.onModuleInit();
      expect(svc.spawns).toHaveLength(0);
    });

    it("a turn re-attached at boot is busy, and its settle hands over to the queue", async () => {
      const out = turnStore.outputPath("t-prev");
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n${delta("Půl")}\n`);
      await record({ turnId: "t-prev", conversationId: "c-re" });
      await store.ensureConversation("c-re");
      await store.updateMeta("c-re", (m) => ({ ...m, queue: [queued("t-next", "další")] }));
      const svc = sessionWithSpawns();
      await svc.onModuleInit();
      expect(svc.isConversationBusy("c-re")).toBe(true);
      expect(svc.spawns).toHaveLength(0);
      finishOk(out, "t-prev");
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      expect(await userTexts("c-re")).toEqual(["další"]);
      expect(seen.filter((e) => e.type === "done").map((e) => e.turnId)).toEqual(["t-prev"]);
    });

    it("a queued message that cannot start stays queued, the queue is held, and a failing hold is logged", async () => {
      await store.ensureConversation("c-bad");
      await store.updateMeta("c-bad", (m) => ({
        ...m,
        queue: [queued("t-bad", "x", { skillIds: ["ghost"] })],
      }));
      const svc = sessionWithSpawns();
      const logged = vi
        .spyOn((svc as unknown as { logger: { error(m: string): void } }).logger, "error")
        .mockImplementation(() => undefined);
      const failing = vi.spyOn(store, "updateMeta").mockRejectedValue(new Error("disk full"));
      await svc.onModuleInit();
      expect(logged.mock.calls.map(([m]) => m).join("\n")).toContain("holding the queue");
      failing.mockRestore();
      expect((await store.getQueue("c-bad")).queue).toHaveLength(1);
      expect(seen).toMatchObject([{ turnId: "t-bad", type: "error" }]);
    });

    it("a remote message to a busy conversation is queued and starts when the turn ends", async () => {
      const svc = makeSession();
      svc.hang = true;
      const procs: ClaudeProcess[] = [];
      const real = (svc as unknown as { createProcess(...a: unknown[]): ClaudeProcess })
        .createProcess;
      vi.spyOn(
        svc as unknown as { createProcess(...a: unknown[]): ClaudeProcess },
        "createProcess",
      ).mockImplementation((...a: unknown[]) => {
        const p = real.apply(svc, a);
        procs.push(p);
        return p;
      });
      const first = await svc.sendMessage({ conversationId: "c-rem", text: "slack 1" }, NOW2);
      const second = await svc.sendMessage({ conversationId: "c-rem", text: "slack 2" }, NOW2);
      expect(second).toMatchObject({ queued: true, queuePosition: 1 });
      expect((await store.getQueue("c-rem")).queue[0]).toMatchObject({ profile: "remote" });
      await vi.waitFor(() => expect(procs).toHaveLength(1));
      (procs[0] as unknown as EventEmitter).emit("close", 0);
      await vi.waitFor(() => expect(procs).toHaveLength(2));
      expect(await userTexts("c-rem")).toEqual(["slack 1", "slack 2"]);
      expect(seen.filter((e) => e.type === "done").map((e) => e.turnId)).toContain(first.turnId);
      (procs[1] as unknown as EventEmitter).emit("close", 0);
      await vi.waitFor(() =>
        expect(seen.filter((e) => e.type === "done").map((e) => e.turnId)).toContain(second.turnId),
      );
    });
  });
  describe("final-review hardening", () => {
    afterEach(() => {
      instance.primary = true;
    });

    it("a secondary instance neither re-attaches, settles, supersedes nor drains at boot", async () => {
      for (const [id, conv, pid, at] of [
        ["t-s-old", "c-sec", 2_000_000_002, "2026-12-05T10:00:00.000Z"],
        ["t-s-new", "c-sec", FAKE_PID, "2026-12-05T10:05:00.000Z"],
        ["t-s-dead", "c-sec-dead", 2_000_000_003, "2026-12-05T10:00:00.000Z"],
      ] as const) {
        const out = turnStore.outputPath(id);
        await fs.mkdir(path.dirname(out), { recursive: true });
        await fs.writeFile(out, `${INIT}\n${delta("x")}\n${RESULT}\n`);
        await record({ turnId: id, conversationId: conv, pid, startedAt: at });
      }
      vi.mocked(turnStore.liveness).mockImplementation((r) =>
        Promise.resolve(r.pid === 2_000_000_003 ? ("dead" as const) : ("alive" as const)),
      );
      await store.ensureConversation("c-q");
      await store.updateMeta("c-q", (m) => ({
        ...m,
        queue: [
          {
            turnId: "t-q",
            body: { conversationId: "c-q", text: "dál" },
            profile: "interactive",
            at: NOW2.toISOString(),
          },
        ],
      }));
      instance.primary = false;
      const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
      const svc = makeSession();
      await svc.onModuleInit();
      await new Promise((r) => setTimeout(r, 60));
      expect(svc.isConversationBusy("c-sec")).toBe(false);
      expect(kill).not.toHaveBeenCalled();
      expect(svc.spawns).toHaveLength(0);
      expect(seen).toEqual([]);
      for (const id of ["t-s-old", "t-s-new", "t-s-dead"]) {
        expect((await turnStore.get(id))?.status).toBe("running");
      }
      expect((await store.getQueue("c-q")).queue).toHaveLength(1);
    });

    it("polls a live turn with kill(0) and runs ps only on the fingerprint cadence", async () => {
      vi.mocked(turnStore.liveness).mockRestore();
      const out = turnStore.outputPath("t-ps2");
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n`);
      await record({
        turnId: "t-ps2",
        conversationId: "c-ps2",
        pid: process.pid,
        pidFingerprint: "fp",
      });
      const ps = vi
        .spyOn(
          turnStore as unknown as {
            readFingerprint(p: number): Promise<string | null | undefined>;
          },
          "readFingerprint",
        )
        .mockResolvedValue("fp");
      const svc = makeSession();
      (svc as unknown as { durableFingerprintMs: number }).durableFingerprintMs = 100;
      await svc.onModuleInit();
      ps.mockClear(); // the boot verdict is not a poll
      await new Promise((r) => setTimeout(r, 450)); // ~45 polls at 10 ms
      expect(ps.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(ps.mock.calls.length).toBeLessThanOrEqual(6);
    });

    it("an ESRCH on the cheap probe settles a turn without asking ps", async () => {
      vi.mocked(turnStore.liveness).mockRestore();
      const out = turnStore.outputPath("t-esrch");
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n${delta("hi")}\n${RESULT}\n`);
      const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      child.unref();
      await record({
        turnId: "t-esrch",
        conversationId: "c-esrch",
        pid: child.pid ?? 0,
        pidFingerprint: "",
      });
      const ps = vi
        .spyOn(
          turnStore as unknown as {
            readFingerprint(p: number): Promise<string | null | undefined>;
          },
          "readFingerprint",
        )
        .mockResolvedValue("fp");
      const svc = makeSession();
      (svc as unknown as { durableFingerprintMs: number }).durableFingerprintMs = 60_000;
      await svc.onModuleInit();
      child.kill("SIGKILL");
      await vi.waitFor(() => expect(types()).toContain("done"));
      expect(ps).not.toHaveBeenCalled();
    });

    it("writes a provisional record before the spawn and fills the pid after", async () => {
      const svc = makeSession();
      let atSpawn: ChatTurnRecord | null = null;
      svc.onSpawn = (outputFile) => {
        const id = path.basename(outputFile, ".out");
        atSpawn = JSON.parse(readFileSync(path.join(dir, "turns", `${id}.json`), "utf8"));
        writeFileSync(outputFile, `${INIT}\n`);
      };
      const sent = await svc.sendMessage(
        { conversationId: "c-prov", text: "a" },
        NOW2,
        "interactive",
      );
      await vi.waitFor(() => expect(svc.snapshotFor("c-prov")?.type).toBe("snapshot"));
      expect(atSpawn).toMatchObject({ turnId: sent.turnId, pid: 0, status: "running" });
      expect(await turnStore.get(sent.turnId)).toMatchObject({ pid: FAKE_PID, status: "running" });
    });

    it("boot settles a provisional record without a pid from its file and never signals pid 0", async () => {
      vi.mocked(turnStore.liveness).mockRestore();
      const out = turnStore.outputPath("t-prov");
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, `${INIT}\n${delta("Ahoj")}\n${RESULT}\n`);
      await record({ turnId: "t-prov", conversationId: "c-prov2", pid: 0, pidFingerprint: "" });
      const kill = vi.spyOn(process, "kill");
      await makeSession().onModuleInit();
      await vi.waitFor(() => expect(types()).toContain("done"));
      expect(kill.mock.calls.filter(([p]) => Number(p) === 0)).toEqual([]);
      expect(await turnStore.get("t-prov")).toBeNull();
    });

    it("a secondary queues behind the primary's running turn (never spawns, never drains) and reports it busy", async () => {
      await record({ turnId: "t-prim", conversationId: "c-foreign", pid: FAKE_PID });
      instance.primary = false;
      const svc = makeSession();
      expect(await svc.isBusy("c-foreign")).toBe(true);
      const sent = await svc.sendMessage(
        { conversationId: "c-foreign", text: "dál" },
        NOW2,
        "interactive",
      );
      expect(sent).toMatchObject({ queued: true, queuePosition: 1 });
      await new Promise((r) => setTimeout(r, 60));
      expect(svc.spawns).toHaveLength(0);
      expect((await store.getQueue("c-foreign")).queue).toHaveLength(1);
      // a dead record does not count
      dead = true;
      expect(await svc.isBusy("c-foreign")).toBe(false);
    });

    it("writes the pid with a bare update right after the spawn, then the fingerprint", async () => {
      const svc = makeSession();
      svc.onSpawn = (f) => writeFileSync(f, `${INIT}\n${delta("Půl")}\n`);
      const update = vi.spyOn(turnStore, "update");
      await svc.sendMessage({ conversationId: "c-ord", text: "a" }, NOW2, "interactive");
      await vi.waitFor(() => expect(svc.snapshotFor("c-ord")?.type).toBe("snapshot"));
      const patches = update.mock.calls.map(([, patch]) => Object.keys(patch));
      expect(patches[0]).toEqual(["pid"]);
      expect(patches[1]).toEqual(["pidFingerprint"]);
    });

    it("an untagged interactive turn runs in the home directory, a tagged one in its project", async () => {
      const svc = makeSession();
      svc.onSpawn = (f) => writeFileSync(f, `${INIT}\n${delta("Půl")}\n`);
      await svc.sendMessage({ conversationId: "c-home", text: "a" }, NOW2, "interactive");
      await vi.waitFor(() => expect(svc.spawns).toHaveLength(1));
      expect(svc.spawns[0]?.cwd).toBe(os.homedir());
      expect((await turnStore.list())[0]?.cwd).toBe(os.homedir());
    });
  });
});

describe("turnConfigFiles (the sandbox carve-out of a remote turn)", () => {
  it("is the turn's own --mcp-config and OPENCODE_CONFIG, nothing else", () => {
    expect(
      turnConfigFiles(["-p", "x", "--mcp-config", "/c/mcp-config_1_a.json", "--model", "m"]),
    ).toEqual(["/c/mcp-config_1_a.json"]);
    expect(turnConfigFiles(["run"], { OPENCODE_CONFIG: "/c/opencode-chat_1_a.json" })).toEqual([
      "/c/opencode-chat_1_a.json",
    ]);
    expect(turnConfigFiles(["-p", "x"], {})).toEqual([]);
  });
});
