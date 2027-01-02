import * as path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  AGENT_ID_REGEX,
  type CreateMcpServerInput,
  type McpServer,
  McpServerSchema,
  type UpdateMcpServerInput,
} from "@zibby/contracts";
import { KbMcpAuthService } from "../kb/kb-mcp-auth.service";
import { EntityFileStore } from "../shared/file-storage";
import { safeJson } from "../shared/file-storage/file-utils";
import {
  type MachineState,
  mcpStateFile,
  mutateMachineState,
  readMachineState,
} from "../shared/machine-state";
import { McpCredentialsStore } from "./mcp-credentials.store";
import {
  InvalidMcpServerIdError,
  McpServerConflictError,
  McpServerNotFoundError,
} from "./mcp.errors";

export const MCP_DIR = "MCP_DIR";
/** DI token for this machine's on/off file (`<data>/mcp-enabled.json`). */
export const MCP_ENABLED_FILE = "MCP_ENABLED_FILE";

/** Stable id of the built-in entity-directory MCP server (Phase 106). */
export const ENTITY_MCP_SERVER_ID = "zibby-entities";

/** Stable id of the built-in, team-scoped, read-only knowledge-base MCP server (Task 7b). */
export const KB_MCP_SERVER_ID = "zibby-kb";

/** Stable id of the built-in run-control MCP server (`ask_operator`, D-ASK). */
export const RUN_MCP_SERVER_ID = "zibby-run";

/**
 * ZIBBY's own in-process servers. They exist without a recipe file, are on unless
 * switched off on this machine, and their URL always points at this process.
 */
const BUILTIN_SERVERS = [
  {
    id: ENTITY_MCP_SERVER_ID,
    name: "ZIBBY entities",
    desc:
      "Internal entity directory: list_entities over ZIBBY's own catalogs " +
      "(skills/mcp/commands/hooks/projects/companies/integrations/loops/" +
      "automations) plus recall_memory over the mozek (the operator's brain / Obsidian vault).",
    route: "/api/memory/mcp",
  },
  {
    id: KB_MCP_SERVER_ID,
    name: "ZIBBY team knowledge base",
    desc:
      "Read-only, team-scoped knowledge-base search/read (search_team_kb, " +
      "read_team_kb_note) — see docs/api/teams.md.",
    route: "/api/kb/mcp",
  },
  {
    id: RUN_MCP_SERVER_ID,
    name: "ZIBBY run control",
    desc:
      "ask_operator: an agent asks the operator one question through the approval " +
      "gate — see docs/api/approvals.md.",
    route: "/api/runs/mcp",
  },
] as const;

export const isBuiltinMcpServer = (id: string): boolean => BUILTIN_SERVERS.some((b) => b.id === id);

/**
 * Durable, file-backed persistence for MCP servers — one `<id>.json` each.
 * `hasCredentials` is intentionally NOT persisted — it's a read-time computation
 * the controller layers on from the credentials store — so it's stripped on
 * serialize and defaulted on parse (the schema default is `false`). Same JSON
 * store pattern as integrations; there is intentionally no database.
 * `enabled` is this machine's state (`mcp-enabled.json`), never read from or written
 * to a recipe file; a server without an entry is off (built-ins: on).
 */
@Injectable()
export class McpServersStorageService extends EntityFileStore<McpServer> {
  protected readonly fileExt = ".json";
  protected readonly idRegex = AGENT_ID_REGEX;

  private readonly stateFile: string;

  constructor(
    @Inject(MCP_DIR) dir: string,
    private readonly credentials: McpCredentialsStore,
    private readonly kbAuth: KbMcpAuthService,
    @Optional() @Inject(MCP_ENABLED_FILE) stateFile?: string,
  ) {
    super(dir);
    this.stateFile = path.resolve(stateFile ?? mcpStateFile());
  }

  /**
   * Refresh the built-ins' bearer credential on every boot (`KbMcpAuthGuard` on their
   * routes). Always the RUN token, never the chat token: runs mount these rows, and it
   * is the token that fails CLOSED without a live run id. It lives only in the
   * credentials store, never in `headers` (served as-is over `GET /api/mcp-servers`).
   * Nothing is written to the recipes dir.
   */
  async onModuleInit(): Promise<void> {
    await super.onModuleInit();
    for (const { id } of BUILTIN_SERVERS) {
      await this.credentials.write(id, { authToken: this.kbAuth.runBearerToken });
    }
  }

  /** A built-in's code definition, overlaid by its recipe file when there is one. */
  private builtin(id: string, recipe?: McpServer): McpServer | undefined {
    const def = BUILTIN_SERVERS.find((b) => b.id === id);
    if (!def) return undefined;
    const port = Number(process.env.PORT ?? 3333);
    return {
      ...(recipe ?? { id: def.id, name: def.name, desc: def.desc, hasCredentials: false }),
      type: "http",
      url: `http://localhost:${port}${def.route}`,
      enabled: true,
    };
  }

  private effective(server: McpServer, state: MachineState): McpServer {
    const enabled = state[server.id]?.enabled;
    return {
      ...server,
      enabled: typeof enabled === "boolean" ? enabled : isBuiltinMcpServer(server.id),
    };
  }

  /** The recipe (or built-in) definition, before this machine's state. */
  private async definition(id: string): Promise<McpServer> {
    const recipe = await super.get(id).catch((error: unknown) => {
      if (error instanceof McpServerNotFoundError) return undefined;
      throw error;
    });
    const found = this.builtin(id, recipe) ?? recipe;
    if (!found) throw new McpServerNotFoundError(id);
    return found;
  }

  override async get(id: string): Promise<McpServer> {
    return this.effective(await this.definition(id), await readMachineState(this.stateFile));
  }

  override async list(): Promise<McpServer[]> {
    const [recipes, state] = await Promise.all([super.list(), readMachineState(this.stateFile)]);
    const byId = new Map(recipes.map((s) => [s.id, s]));
    for (const { id } of BUILTIN_SERVERS) {
      const builtin = this.builtin(id, byId.get(id));
      if (builtin) byId.set(id, builtin);
    }
    return [...byId.values()].map((s) => this.effective(s, state)).sort(this.compare);
  }

  private async setEnabled(id: string, enabled: boolean): Promise<void> {
    await mutateMachineState(this.stateFile, (state) => {
      state[id] = { ...state[id], enabled };
      return true;
    });
  }

  async create(input: CreateMcpServerInput): Promise<McpServer> {
    this.resolveFile(input.id); // refuse unsafe ids before parsing
    if (isBuiltinMcpServer(input.id)) throw new McpServerConflictError(input.id);
    const server = McpServerSchema.parse({ ...input });
    const created = await this.createEntity(input.id, () => server);
    if (created === null) throw new McpServerConflictError(input.id);
    await this.setEnabled(server.id, server.enabled);
    return server;
  }

  async update(id: string, patch: UpdateMcpServerInput): Promise<McpServer> {
    const base = await this.definition(id);
    const { enabled, ...rest } = patch;
    // Identity + transport type are immutable; everything else is a partial overwrite.
    const merged: McpServer = { ...base, ...rest, id: base.id, type: base.type };
    if (!isDeepStrictEqual(merged, base)) await this.writeEntity(merged);
    if (enabled !== undefined) await this.setEnabled(id, enabled);
    return this.get(id);
  }

  /** Deleting a built-in only resets it: its recipe file and this machine's toggle. */
  override async delete(id: string): Promise<void> {
    await super.delete(id).catch((error: unknown) => {
      if (!(isBuiltinMcpServer(id) && error instanceof McpServerNotFoundError)) throw error;
    });
    await mutateMachineState(this.stateFile, (state) => (id in state ? delete state[id] : false));
  }

  protected idOf(server: McpServer): string {
    return server.id;
  }

  protected serialize(server: McpServer): string {
    // `hasCredentials` is computed at read time, `enabled` is this machine's state.
    const persisted: Partial<McpServer> = { ...server };
    delete persisted.hasCredentials;
    delete persisted.enabled;
    return JSON.stringify(persisted);
  }

  /** A recipe's `enabled` (older files carry it) is never trusted. */
  protected tryParse(raw: string): McpServer | null {
    const json = safeJson(raw);
    if (!json || typeof json !== "object") return null;
    return McpServerSchema.safeParse({ ...json, enabled: false }).data ?? null;
  }

  protected compare(a: McpServer, b: McpServer): number {
    return a.id.localeCompare(b.id);
  }

  protected notFound(id: string): Error {
    return new McpServerNotFoundError(id);
  }

  protected invalidId(id: string): Error {
    return new InvalidMcpServerIdError(id);
  }
}
