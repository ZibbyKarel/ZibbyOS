import { promises as fs } from "node:fs";
import path from "node:path";
import { Injectable, Logger } from "@nestjs/common";
import type { AiEngine, ChatCommand, ChatCommandResult, ChatMemoryFiles } from "@zibby/contracts";
import { ChatFilesService } from "../files/chat-files.service";
import { resolveClaudeLocations } from "../inventory/claude-locations";
import { ProjectsStorageService } from "../projects/projects.storage.service";
import { type CustomCommandEntry, builtinCommands, customCommand } from "./chat-commands.registry";
import { ChatSessionService } from "./chat-session.service";
import { ChatTranscriptStore } from "./chat-transcript.store";

export type RunCommandOutcome =
  | { status: "ok"; result: ChatCommandResult }
  | { status: "notFound" }
  | { status: "busy" };

/** `description` / `argument-hint` from a command file's leading `---` block (flat `key: value`). */
function parseFrontmatter(text: string): { description: string; argumentHint?: string } {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const field = (key: string): string | undefined => {
    const line = block.split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
    const value = line
      ?.slice(key.length + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    return value || undefined;
  };
  const argumentHint = field("argument-hint");
  return { description: field("description") ?? "", ...(argumentHint ? { argumentHint } : {}) };
}

/** A command name the composer can use: `a`, `a.b-c`, `a:b` (nested). Rejects "", spaces, "/". */
const COMMAND_NAME = /^[\w.-]+(:[\w.-]+)*$/;

/**
 * `.md` files below `dir`. Symlinked files and dirs are followed (Claude does too) while
 * their realpath stays under `root`; `ancestors` (real dirs on the current path) stops cycles.
 */
async function markdownFiles(
  dir: string,
  root: string,
  ancestors: ReadonlySet<string>,
): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (e) => {
      const full = path.join(dir, e.name);
      const real = await fs.realpath(full).catch(() => null);
      if (!real || (real !== root && !real.startsWith(root + path.sep))) return [];
      const stat = await fs.stat(full).catch(() => null);
      if (stat?.isDirectory()) {
        if (ancestors.has(real)) return [];
        return markdownFiles(full, root, new Set([...ancestors, real]));
      }
      return stat?.isFile() && e.name.endsWith(".md") ? [full] : [];
    }),
  );
  return nested.flat();
}

/** Slash commands: the registry plus the operator's custom commands, and the `/clear` runner. */
@Injectable()
export class ChatCommandsService {
  private readonly logger = new Logger(ChatCommandsService.name);

  constructor(
    private readonly session: ChatSessionService,
    private readonly store: ChatTranscriptStore,
    private readonly projects: ProjectsStorageService,
    private readonly files: ChatFilesService,
  ) {}

  protected claudeDir(): string {
    return resolveClaudeLocations().claudeDir;
  }

  private async projectPath(projectId: string | undefined): Promise<string | undefined> {
    if (!projectId) return undefined;
    const project = await this.projects.get(projectId).catch(() => undefined);
    return project?.path || undefined;
  }

  private async scan(root: string, source: "user" | "project"): Promise<CustomCommandEntry[]> {
    const realRoot = await fs.realpath(root).catch(() => null);
    if (!realRoot) return [];
    const files = await markdownFiles(root, realRoot, new Set([realRoot]));
    const entries = await Promise.all(
      files.map(async (file) => {
        const text = await fs.readFile(file, "utf8").catch(() => "");
        const name = path.relative(root, file).slice(0, -".md".length).split(path.sep).join(":");
        return { name, source, ...parseFrontmatter(text) };
      }),
    );
    return entries.filter((e) => COMMAND_NAME.test(e.name));
  }

  async list(engine: AiEngine, projectId?: string): Promise<ChatCommand[]> {
    const projectDir = await this.projectPath(projectId);
    const [user, project] = await Promise.all([
      this.scan(path.join(this.claudeDir(), "commands"), "user"),
      projectDir ? this.scan(path.join(projectDir, ".claude", "commands"), "project") : [],
    ]);
    const byName = new Map<string, CustomCommandEntry>();
    for (const entry of [...user, ...project]) byName.set(entry.name, entry); // project shadows user
    const builtin = builtinCommands(engine);
    const taken = new Set(builtin.map((c) => c.name));
    const custom = [...byName.values()]
      .filter((e) => !taken.has(e.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => customCommand(engine, e));
    return [...builtin, ...custom];
  }

  /** Run a `server` command against the conversation (the engine is the one its session uses). */
  async run(conversationId: string, name: string): Promise<RunCommandOutcome> {
    if (!(await this.store.conversationExists(conversationId))) return { status: "notFound" };
    const { engine } = await this.store.getSession(conversationId);
    const command = builtinCommands(engine).find((c) => c.name === name);
    if (!command?.available || command.execution !== "server") return { status: "notFound" };
    if (this.session.isConversationBusy(conversationId)) return { status: "busy" };
    switch (command.name) {
      case "clear": {
        const { cleared } = await this.session.clearSession(conversationId);
        return cleared ? { status: "ok", result: { kind: "done" } } : { status: "busy" };
      }
      default:
        // A server command added to the registry must get a case above (args are not used yet).
        return { status: "notFound" };
    }
  }

  async memoryFiles(projectId?: string): Promise<ChatMemoryFiles> {
    const projectDir = await this.projectPath(projectId);
    const userPath = path.join(this.claudeDir(), "CLAUDE.md");
    const candidates = [
      { path: userPath, title: "User CLAUDE.md", trusted: true },
      ...(projectDir
        ? [{ path: path.join(projectDir, "CLAUDE.md"), title: "Project CLAUDE.md", trusted: false }]
        : []),
    ];
    const registered = await Promise.all(
      candidates.map(async (c) => ({
        c,
        res: await (c.trusted ? this.files.registerTrusted(c.path) : this.files.register(c.path)),
      })),
    );
    return {
      files: registered.flatMap(({ c, res }) => {
        if (res.ok) return [{ fileId: res.fileId, path: res.path, title: c.title }];
        // A missing file is normal; anything else is worth knowing about.
        if (res.reason !== "file not found") {
          this.logger.warn(`memory file ${c.path} not offered: ${res.reason}`);
        }
        return [];
      }),
    };
  }
}
