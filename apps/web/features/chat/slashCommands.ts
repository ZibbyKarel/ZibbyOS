import type { ChatCommand } from "@zibby/contracts";

/** A command name as typed: starts with a letter, then word chars, `:` (nested) or `-`. */
const SLASH_INPUT = /^\/([A-Za-z][\w:-]*)(?:\s+([\s\S]*))?$/;

/**
 * The leading `/name args` of a draft. Only a leading slash counts: `//x`, a path
 * (`/Users/me`), a URL or a slash mid-text are plain text, not commands.
 */
export function parseSlashInput(text: string): { name: string; args: string } | null {
  const match = SLASH_INPUT.exec(text.trimStart());
  if (!match?.[1]) return null;
  return { name: match[1], args: (match[2] ?? "").trim() };
}

export interface SlashRoute {
  /** `send`: a normal chat turn · `server`/`client`: run the command · `blocked`: show its reason, send nothing. */
  route: "send" | "server" | "client" | "blocked";
  command?: ChatCommand;
  args?: string;
}

/** Decide what a submitted draft does. An unknown `/xyz` (a skill, custom text) is sent as-is. */
export function routeSlash(text: string, commands: ChatCommand[]): SlashRoute {
  const parsed = parseSlashInput(text);
  const command = parsed && commands.find((c) => c.name === parsed.name);
  if (!parsed || !command) return { route: "send" };
  const { args } = parsed;
  if (!command.available) return { route: "blocked", command, args };
  if (command.execution === "server") return { route: "server", command, args };
  if (command.execution === "client") return { route: "client", command, args };
  return { route: "send", command, args };
}

/** The `/` picker order: commands first, then skills (a skill a command shadows is dropped). */
export function orderSlashRows<C extends { name: string }, S extends { name: string }>(
  commands: C[],
  skills: S[],
): (C | S)[] {
  const taken = new Set(commands.map((c) => c.name));
  return [...commands, ...skills.filter((s) => !taken.has(s.name))];
}

/** Reasons the API reports for an unavailable builtin → their `chat.commands.reason.*` catalog key. */
export const UNAVAILABLE_REASON_KEYS = {
  "Compaction is not supported for opencode sessions yet": "reason.compactOpencode",
  "Only available on the claude engine": "reason.claudeOnly",
  "Custom commands run on the claude engine only": "reason.customClaudeOnly",
} as const;

/** Builtin command → its `chat.commands.desc.*` catalog key (custom commands bring their own text). */
export const BUILTIN_DESCRIPTION_KEYS = {
  compact: "desc.compact",
  clear: "desc.clear",
  memory: "desc.memory",
  model: "desc.model",
  context: "desc.context",
  cost: "desc.cost",
  focus: "desc.focus",
  help: "desc.help",
} as const;
