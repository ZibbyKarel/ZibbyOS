import type { AiEngine, ChatCommand } from "@zibby/contracts";

type Builtin = Pick<ChatCommand, "name" | "description" | "argumentHint" | "execution"> & {
  /** Reason the command does not work on opencode; absent = available on both engines. */
  opencodeUnavailable?: string;
};

/** Fixed order: this is how the composer lists them. */
const BUILTINS: Builtin[] = [
  {
    name: "compact",
    description: "Summarise the conversation to free up context",
    argumentHint: "[focus]",
    execution: "passthrough",
    opencodeUnavailable: "Compaction is not supported for opencode sessions yet",
  },
  { name: "clear", description: "Start a fresh session in this conversation", execution: "server" },
  { name: "memory", description: "Open the CLAUDE.md memory files", execution: "client" },
  { name: "model", description: "Choose the model for the next turns", execution: "client" },
  {
    name: "context",
    description: "Show how much of the context window is used",
    execution: "passthrough",
    opencodeUnavailable: "Only available on the claude engine",
  },
  {
    name: "cost",
    description: "Show the session's token usage and cost",
    execution: "passthrough",
    opencodeUnavailable: "Only available on the claude engine",
  },
  {
    name: "focus",
    description: "Toggle the log between full and focus mode",
    execution: "client",
  },
  { name: "help", description: "List the available commands", execution: "client" },
];

const CUSTOM_OPENCODE_REASON = "Custom commands run on the claude engine only";

/** The builtin commands with per-engine availability. */
export function builtinCommands(engine: AiEngine): ChatCommand[] {
  return BUILTINS.map(({ opencodeUnavailable, ...cmd }) => {
    const unavailable = engine === "opencode" ? opencodeUnavailable : undefined;
    return {
      ...cmd,
      source: "builtin",
      available: !unavailable,
      ...(unavailable ? { unavailableReason: unavailable } : {}),
    };
  });
}

export interface CustomCommandEntry {
  name: string;
  description: string;
  argumentHint?: string;
  source: "user" | "project";
}

/** A custom (`.claude/commands`) command: sent through to claude as the turn text. */
export function customCommand(engine: AiEngine, entry: CustomCommandEntry): ChatCommand {
  const available = engine === "claude";
  return {
    ...entry,
    execution: "passthrough",
    available,
    ...(available ? {} : { unavailableReason: CUSTOM_OPENCODE_REASON }),
  };
}
