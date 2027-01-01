import * as os from "node:os";
import * as path from "node:path";
import { promises as fs } from "node:fs";
import { type Agent } from "@zibby/contracts";
import { AgentsStorageService } from "../agents/agents.storage.service";
import { chatBrowserMcpServer } from "../browser-live/browser-live";
import { type OperatorMcpServer } from "../inventory/operator-mcp-servers";
import { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { collisionResistantId, ensureDir } from "../shared/file-storage";
import { SystemConfigStore } from "../system/system-config.store";
import { AttachmentStorageService } from "../tasks/attachment-storage.service";
import { buildAboutPromptSection } from "./chat-about-prompt";
import { buildAttachmentPromptSection } from "./chat-attachment-prompt";
import { CHAT_APPROVAL_WAIT_MS } from "./chat-gate.service";
import { ChatMcpAuthService } from "./chat-mcp-auth.service";
import { buildAgentChatPrompt, chatAgentReadTools } from "./chat-agent-prompt";
import { buildChatPrompt } from "./chat-persona";
import {
  OPENCODE_CHAT_EXCLUDED_SERVERS,
  OPENCODE_CHAT_NOTE,
  OPENCODE_CHAT_REMOTE_SERVERS,
  buildOpencodeChatConfig,
  isPlaywrightMcpServer,
  opencodeChatArgs,
  opencodeChatEnv,
} from "./chat-opencode";
import { type ChatTurnProfile, DEFAULT_TURN_PROFILE } from "./chat-turn-profile";
import { ChatToolResultRegistry } from "./chat-tool-result.registry";
import { describeTarget } from "./chat-tools.service";
import {
  CHAT_BROWSER_SERVER,
  CHAT_CLAUDE_SETTINGS,
  CHAT_HIDDEN_BUILTIN_TOOLS,
  CHAT_SLACK_TOOLS,
  type ChatTurnTags,
  hiddenBuiltinTools,
} from "./chat-turn-config";

/** What one turn is launched with: its system prompt, CLI arguments, environment and MCP config. */
export class ChatTurnSetup {
  constructor(
    private readonly toolResults: ChatToolResultRegistry,
    private readonly agents: AgentsStorageService,
    private readonly systemConfig: SystemConfigStore,
    private readonly attachmentStorage: AttachmentStorageService,
    private readonly mcpAuth: ChatMcpAuthService,
    private readonly kbMcpAuth: KbMcpAuthService,
    private readonly chatDir: string,
    private readonly effectiveModel: (tags?: ChatTurnTags, agentModel?: string) => string,
    private readonly connectedServiceBrowsers: (
      text: string,
    ) => Promise<Record<string, Record<string, unknown>>>,
    private readonly operatorMcpServers: (cwd: string) => Promise<OperatorMcpServer[]>,
  ) {}

  /** Build the verified CLI argument vector for one turn. Exposed for the args test.
   * Async since {@link toolArgs} spills the `--mcp-config` (now secret-bearing —
   * see its docblock) to a file before returning the path. */
  async buildArgs(
    text: string,
    sessionId: string | null,
    conversationId: string,
    teamId?: string,
    tags?: ChatTurnTags,
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
    /** An interactive turn's own bearer token (replaces the boot tokens in the MCP headers). */
    turnToken?: string,
  ): Promise<string[]> {
    const agent = await this.turnAgent(conversationId);
    const prompt = await this.buildPrompt(conversationId, agent, tags);
    const interactive = profile === "interactive";
    const args = [
      "-p",
      text,
      // the operator's user setup (connectors, MCP servers, plugins) minus hooks;
      // CLAUDE.md + auto-memory are off via CHAT_CLAUDE_ENV (see createProcess).
      "--setting-sources",
      // Interactive = terminal parity: user hooks and project commands/CLAUDE.md load.
      interactive ? "user,project,local" : "user",
      ...(interactive ? [] : ["--settings", CHAT_CLAUDE_SETTINGS]),
      // Hide the built-in tools (Bash/Write/Edit/…). ZIBBY chat is a conversational
      // butler, not a coding agent: its only way to ACT is the `zibby` MCP tools
      // (create_task delegates real work to the workflow). Without this the model
      // tries to build things itself with Bash/Write instead of dispatching a task.
      // A denylist, not `--tools ""`: a `--tools` value also dropped the claude.ai
      // connectors (verified 2026-10-26, not re-checked since), which the Slack
      // allowlist below needs. Read-only built-ins (Read/Glob/Grep) run
      // without a permission prompt, so they MUST stay on this list; everything else
      // is left to the `auto` permission classifier.
      // Interactive: no builtin denylist (the terminal has Bash/Write/Edit); an `@agent`
      // turn still never spawns a task.
      ...(interactive && !agent
        ? []
        : [
            "--disallowedTools",
            // Inline delegation, not a run: an `@agent` turn may read, but never spawn a task.
            // Remote: no browser is mounted (turnBrowsers); denied too, in case one loads anyway.
            interactive
              ? "mcp__zibby__create_task"
              : `${
                  agent
                    ? `${hiddenBuiltinTools(chatAgentReadTools(agent))},mcp__zibby__create_task`
                    : CHAT_HIDDEN_BUILTIN_TOOLS
                },${CHAT_BROWSER_SERVER}`,
          ]),
      // Persona (tone) is operator-selectable and read live from SystemConfig; the
      // answer/ask/act governor inside is constant across personas.
      "--append-system-prompt",
      prompt,
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--model",
      this.effectiveModel(tags, agent?.model),
      // Operator's call (2026-11-05): `auto`, not `dontAsk` — the chat is a window onto
      // the operator's terminal and may use every claude.ai connector (Jira, …). The CLI's
      // classifier decides off-list calls, so connector WRITES (Slack send, Jira
      // create/transition) are no longer hard-denied; `--disallowedTools` still is.
      "--permission-mode",
      interactive ? "bypassPermissions" : "auto",
    ];
    if (sessionId) args.push("--resume", sessionId);
    args.push(...(await this.toolArgs(conversationId, teamId, turnToken, text, profile)));
    return args;
  }

  /**
   * A single `@agent` mention hands the turn to that agent: its own instructions
   * replace the persona/governor, it answers in the chat, and `create_task` is off.
   * A vanished agent falls back to the normal ZIBBY turn.
   */
  async turnAgent(conversationId: string): Promise<Agent | undefined> {
    const mentions = this.toolResults.getMentions(conversationId);
    const mentioned =
      mentions.length === 1 && mentions[0]?.kind === "agent" ? mentions[0] : undefined;
    return mentioned ? await this.agents.get(mentioned.id).catch(() => undefined) : undefined;
  }

  /** The turn's system prompt (persona or `@agent`, mentions, tags, about, attachments, skill). */
  private async buildPrompt(
    conversationId: string,
    agent: Agent | undefined,
    tags?: ChatTurnTags,
  ): Promise<string> {
    const mentions = this.toolResults.getMentions(conversationId);
    const persona = agent
      ? buildAgentChatPrompt(agent)
      : buildChatPrompt(this.systemConfig.current());
    // D-020: when the operator @mentioned one or more units, tell the model plainly —
    // it still decides WHETHER to call `create_task` (rule 3 of the governor), but if
    // it does, routing is already decided (mentions skip the classifier server-side).
    // With a SINGLE mention it's exactly the Fáze 14.2 line; with several the model is
    // told it must pass `mention` (`create_task`'s optional arg) naming which one.
    const mentionLine = agent
      ? undefined
      : mentions.length === 1 && mentions[0]
        ? `Operátor v této zprávě výslovně oslovil ${describeTarget(mentions[0])} (@mention). ` +
          "Pokud zavoláš create_task, tato volba už má přednost před klasifikací — nemusíš " +
          "znovu vybírat cíl."
        : mentions.length > 1
          ? `Operátor v této zprávě výslovně oslovil více jednotek: ${mentions
              .map((m) => `${describeTarget(m)} (id: ${"id" in m ? m.id : m.kind})`)
              .join(", ")}. Pokud zavoláš create_task pro některou z nich, MUSÍŠ zadat ` +
            "argument mention s jejím id — bez něj nebo s jiným id volání skončí chybou. " +
            "Můžeš create_task zavolat i vícekrát, jednou pro každou oslovenou jednotku."
          : undefined;

    const attachmentSetId = this.toolResults.getAttachmentSetId(conversationId);
    const attachments = attachmentSetId
      ? await this.attachmentStorage.list(attachmentSetId).catch(() => [])
      : [];
    const attachmentSection =
      attachments.length > 0 && attachmentSetId
        ? await buildAttachmentPromptSection(
            attachments,
            this.attachmentStorage.dir(attachmentSetId),
          )
        : undefined;

    const scopeParts = [
      tags?.company ? `firmu "${tags.company.name}" (id: ${tags.company.id})` : undefined,
      tags?.project
        ? `projekt "${tags.project.name}" (id: ${tags.project.id}${tags.project.path ? `, cesta: ${tags.project.path}` : ""})`
        : undefined,
    ].filter(Boolean);
    const scopeLine =
      scopeParts.length > 0
        ? `Operátor tuto zprávu vztáhl k: ${scopeParts.join(", ")} (#tag). Odpovídej v jeho kontextu; ` +
          "pokud zavoláš create_task pro projekt, předej jeho cestu v argumentu paths."
        : undefined;
    const skillSection = tags?.skills?.length
      ? `Operátor pro tuto zprávu vybral skilly (/skill) v tomto pořadí: ` +
        `${tags.skills.map((s) => `"${s.name}"`).join(", ")}. Řiď se jejich instrukcemi — ` +
        `doplňují pravidla výše, nikdy je nenahrazují:\n\n` +
        tags.skills.map((s) => `## Skill /${s.name}\n${s.instructions}`).join("\n\n")
      : undefined;
    return [
      persona,
      mentionLine,
      scopeLine,
      tags?.about ? buildAboutPromptSection(tags.about) : undefined,
      attachmentSection,
      skillSection,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  /** The base URL the spawned `claude` reaches the in-process MCP server at, scoped to
   * this conversation so the (stateless, one-request-per-call) MCP controller can queue
   * `create_task` results and read the explicit target for the right conversation. */
  private mcpBaseUrl(conversationId: string): string {
    const base = process.env.ZIBBY_API_BASE ?? `http://localhost:${process.env.PORT ?? 3333}`;
    return `${base}/api/chat/mcp?conversationId=${encodeURIComponent(conversationId)}`;
  }

  /** The inline-approval gate the opencode chat plugin POSTs to (and polls under). */
  private gateUrl(conversationId: string): string {
    const base = process.env.ZIBBY_API_BASE ?? `http://localhost:${process.env.PORT ?? 3333}`;
    return `${base}/api/chat/gate?conversationId=${encodeURIComponent(conversationId)}`;
  }

  /** The base URL the spawned `claude` reaches the `zibby-kb` MCP server at
   * (Task 8) — mirrors {@link mcpBaseUrl}'s shape. `teamId` (the operator's
   * `@`-mention tag for this turn) rides as the `?teamId=` query param, exactly
   * like `conversationId` does above, and is OMITTED entirely when the turn
   * carries no tag — `KbMcpController` reads its absence as "no ceiling", not
   * as an empty-string team id. */
  private kbMcpUrl(teamId?: string): string {
    const base = process.env.ZIBBY_API_BASE ?? `http://localhost:${process.env.PORT ?? 3333}`;
    const query = teamId ? `?teamId=${encodeURIComponent(teamId)}` : "";
    return `${base}/api/kb/mcp${query}`;
  }

  /**
   * MCP tool wiring (`--mcp-config` + `--allowedTools`): point the turn at the
   * in-process HTTP MCP server (server id `zibby`), carrying the per-boot bearer
   * token (see {@link ChatMcpAuthService}) the new {@link ChatMcpAuthGuard} requires,
   * and allow its six tools. The CLI round-trips tool-use against this under the
   * verified chat spawn config.
   *
   * Task 8 adds a SECOND server entry, `zibby-kb` — the load-bearing part of that
   * task: without it, `KbScopeService.rootsForChat` is unreachable dead code and a
   * chat turn can never read any team's knowledge base, no matter how the KB
   * endpoint itself is guarded/scoped. It carries the KB auth service's **chat**
   * token (`KbMcpAuthService.chatBearerToken`) — never the run token, and never
   * `ChatMcpAuthService.bearerToken` (that's the unrelated `zibby` server's own
   * guard). The token is what `KbMcpAuthGuard` uses to decide the caller path
   * (`req.kbCaller`), NOT the presence of `X-Zibby-Run-Id` — see
   * `KbMcpAuthService`'s and `KbMcpController`'s class docs for the full
   * rationale and the four-row truth table this depends on.
   *
   * The token must never land on argv (`ps`-visible to any local user — the exact
   * bug class T5c/`68de5655` fixed for the runner's `--mcp-config`, which this
   * service's inline-JSON shape had NOT yet picked up). So the whole config —
   * including BOTH servers' `Authorization: Bearer …` headers — is spilled to a
   * `0600` file under the chat dir (`resolveChatDir()`, gitignored) and passed as
   * `--mcp-config <path>`; only the file PATH goes on argv. A fresh, collision-safe
   * filename per call (mirrors the runner's `buildMcpConfigArgs`, minus a shared
   * per-run sandbox dir chat doesn't have). {@link runTurn} deletes it on every exit
   * path of the turn, and {@link onModuleInit} sweeps any a crash left. It now
   * holds ZibbyOS's own servers only: the operator's servers load natively from user
   * settings, so their secrets are never copied into this file.
   *
   * `--allowedTools` widens to cover both servers (`mcp__zibby__*,mcp__zibby-kb__*`).
   * Per commit `eb525567`, this list is a PROMPTING hint, not a toolset filter — a
   * tool left off it still exists and still executes — so what actually makes the
   * KB tools reachable at all is the `mcpServers` entry above, not this list.
   * (Under the former `dontAsk` an off-list claude.ai connector tool was denied;
   * since 2026-11-05 the chat runs `auto`, so off-list connector tools reach the
   * classifier instead — that is how the chat gets Jira & co.)
   *
   * {@link CHAT_SLACK_TOOLS} adds the operator's claude.ai Slack connector, which the
   * CLI loads from the operator's login + user settings (not from `mcpServers`), read +
   * draft only.
   */
  private async toolArgs(
    conversationId: string,
    teamId?: string,
    turnToken?: string,
    text = "",
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
  ): Promise<string[]> {
    const browsers = await this.turnBrowsers(profile, text);
    const config = {
      mcpServers: { ...this.mcpServers(conversationId, teamId, turnToken), ...browsers },
    };
    const file = await this.writeSecretFile("mcp-config", config);
    return [
      "--mcp-config",
      file,
      "--allowedTools",
      // Bash runs without a prompt (operator's call: chat gets the same shell as `cla`).
      [
        "Bash",
        "mcp__zibby__*",
        "mcp__zibby-kb__*",
        ...CHAT_SLACK_TOOLS,
        ...Object.keys(browsers).map((id) => `mcp__${id}__*`),
      ].join(","),
    ];
  }

  /**
   * The browsers a turn mounts (both engines): the signed-in service browsers the message
   * mentions (`zibby-browser-<id>`) and the chat's own `zibby-browser`, which the side panel
   * mirrors live (todo 63). Interactive turns only: a remote (gated) turn works on untrusted
   * inbound content, so it gets no browser and no logged-in profile at all (security audit
   * run-1 §5). No browser server = no Chrome and no CDP port for that turn.
   */
  private async turnBrowsers(
    profile: ChatTurnProfile,
    text: string,
  ): Promise<Record<string, Record<string, unknown>>> {
    if (profile !== "interactive") return {};
    return {
      ...(await this.connectedServiceBrowsers(text)),
      "zibby-browser": chatBrowserMcpServer(this.chatDir),
    };
  }

  /**
   * ZibbyOS's own `zibby` / `zibby-kb` servers (both engines). Both bearer tokens ride in
   * here, so it only ever goes to a 0600 file.
   */
  private mcpServers(
    conversationId: string,
    teamId?: string,
    turnToken?: string,
  ): Record<string, Record<string, unknown>> {
    return {
      zibby: {
        type: "http",
        url: this.mcpBaseUrl(conversationId),
        headers: { Authorization: `Bearer ${turnToken ?? this.mcpAuth.bearerToken}` },
      },
      "zibby-kb": {
        type: "http",
        url: this.kbMcpUrl(teamId),
        headers: { Authorization: `Bearer ${turnToken ?? this.kbMcpAuth.chatBearerToken}` },
      },
    };
  }

  /** Spill a secret-bearing JSON config to a fresh 0600 file under the chat dir. */
  private async writeSecretFile(prefix: string, content: unknown): Promise<string> {
    await ensureDir(this.chatDir);
    const file = path.join(this.chatDir, `${collisionResistantId(prefix)}.json`);
    await fs.writeFile(file, JSON.stringify(content), { mode: 0o600 });
    return file;
  }

  /**
   * one opencode chat turn: the chat prompt (plus {@link OPENCODE_CHAT_NOTE}) as the
   * config's `zibby` agent, the turn's MCP servers ({@link opencodeTurnServers}), the
   * fail-closed permissions + fail-fast chat gate plugin, `--session` resume. The
   * config holds bearer tokens and operator secrets, so it is a 0600 file the caller
   * deletes when the turn ends.
   */
  async buildOpencodeTurn(
    text: string,
    sessionId: string | null,
    conversationId: string,
    model: string,
    teamId?: string,
    tags?: ChatTurnTags,
    profile: ChatTurnProfile = DEFAULT_TURN_PROFILE,
    turnToken?: string,
  ): Promise<{ args: string[]; env: NodeJS.ProcessEnv; configFile: string; serverIds: string[] }> {
    const agent = await this.turnAgent(conversationId);
    const prompt = await this.buildPrompt(conversationId, agent, tags);
    const cwd = tags?.project?.path ?? (profile === "interactive" ? os.homedir() : process.cwd());
    const servers = await this.opencodeTurnServers(
      conversationId,
      cwd,
      profile,
      teamId,
      turnToken,
      text,
    );
    // Inline delegation, not a run: an `@agent` turn never spawns a task (as on Claude).
    // Denied by the config AND by the chat gate plugin (defence in depth).
    const denyTools = agent ? ["zibby_create_task"] : [];
    const { config, serverIds } = buildOpencodeChatConfig(
      `${prompt}\n\n${OPENCODE_CHAT_NOTE}`,
      servers,
      denyTools,
      profile,
    );
    const configFile = await this.writeSecretFile("opencode-chat", config);
    return {
      args: opencodeChatArgs(model, sessionId, text),
      env: opencodeChatEnv(
        configFile,
        cwd,
        serverIds,
        denyTools,
        {
          url: this.gateUrl(conversationId),
          token: turnToken ?? this.mcpAuth.bearerToken,
          deadlineS: (CHAT_APPROVAL_WAIT_MS + 30_000) / 1000,
        },
        profile,
      ),
      configFile,
      serverIds,
    };
  }

  /**
   * the MCP servers an opencode chat turn mounts, later entries winning a name:
   * the OAuth remotes ({@link OPENCODE_CHAT_REMOTE_SERVERS}), the operator's own Claude
   * Code servers (user scope + enabled plugins, minus the ones disabled for `cwd` and
   * {@link OPENCODE_CHAT_EXCLUDED_SERVERS} and the operator's Playwright servers), the
   * turn's browsers ({@link turnBrowsers}: interactive only), then ZibbyOS's own `zibby` /
   * `zibby-kb`, which nothing may shadow. An operator server under a `zibby-browser*` name is
   * never mounted (so a remote turn cannot get one back that way). The chat gate plugin judges
   * the operator's calls (reads run, writes are refused with "delegate via create_task").
   */
  private async opencodeTurnServers(
    conversationId: string,
    cwd: string,
    profile: ChatTurnProfile,
    teamId?: string,
    turnToken?: string,
    text = "",
  ): Promise<Record<string, Record<string, unknown>>> {
    const operator = await this.operatorMcpServers(cwd).catch((): OperatorMcpServer[] => []);
    return {
      ...OPENCODE_CHAT_REMOTE_SERVERS,
      ...Object.fromEntries(
        operator
          .filter(
            (s) =>
              !OPENCODE_CHAT_EXCLUDED_SERVERS.has(s.id) &&
              !s.id.startsWith("zibby-browser") &&
              !isPlaywrightMcpServer(s.id, s.config),
          )
          .map((s) => [s.id, s.config]),
      ),
      ...(await this.turnBrowsers(profile, text)),
      ...this.mcpServers(conversationId, teamId, turnToken),
    };
  }
}
