import type {
  ChatMessage,
  ChatSubagentEntry,
  ChatSubagentLog,
  ChatToolEvent,
  ChatWidget,
} from "@zibby/contracts";
import type { OpenCanvas, OpenFile, OpenFolder, OpenPage, OpenWeb } from "../chat/ChatContext";

/** One thing from the thread that opens in the overlay's side panel. */
export type SessionArtifact =
  | { key: string; kind: "canvas"; title: string; open: OpenCanvas }
  | { key: string; kind: "web"; title: string; open: OpenWeb }
  | { key: string; kind: "file"; title: string; open: OpenFile }
  | { key: string; kind: "folder"; title: string; open: OpenFolder }
  | { key: string; kind: "page"; title: string; open: OpenPage }
  | { key: string; kind: "run"; title: string; id: string }
  | {
      key: string;
      kind: "approval";
      title: string;
      id: string;
      /** The thread's widget, so the pinned card renders the same live body. */
      widget: Extract<ChatWidget, { kind: "approval" }>;
    }
  | { key: string; kind: "browser"; title: string };

/**
 * A Playwright MCP call (`browser_navigate`, `browser_click`, …; the tool name arrives without its
 * `mcp__<server>__` prefix). The first one in a turn opens the browser panel.
 */
export function isBrowserToolEvent(e: Pick<ChatToolEvent, "name">): boolean {
  return e.name.startsWith("browser_");
}

/**
 * Everything in `messages` that opens in the side panel, in order of first appearance, once each.
 * Derived from the same tool events that render the thread's cards — nothing is stored. A later
 * mention of the same thing (e.g. a new canvas version) updates the entry in place.
 */
export function sessionArtifacts(messages: ChatMessage[]): SessionArtifact[] {
  const found = new Map<string, SessionArtifact>();
  const add = (a: SessionArtifact) => found.set(a.key, a);
  for (const message of messages) {
    for (const e of message.toolEvents ?? []) {
      if (isBrowserToolEvent(e)) add({ key: "browser", kind: "browser", title: "Browser" });
      const w = e.widget;
      if (!w) {
        if (e.runRef) add({ key: `run:${e.runRef}`, kind: "run", title: e.runRef, id: e.runRef });
        continue;
      }
      switch (w.kind) {
        case "canvas":
          add({
            key: `canvas:${w.id}`,
            kind: "canvas",
            title: w.title,
            open: { id: w.id, version: w.version, title: w.title },
          });
          break;
        case "web":
          add({
            key: `web:${w.url}`,
            kind: "web",
            title: w.title ?? new URL(w.url).host,
            open: { url: w.url, title: w.title },
          });
          break;
        case "file":
          add({
            key: `file:${w.fileId}`,
            kind: "file",
            title: w.title ?? w.path.split("/").pop() ?? w.path,
            open: { fileId: w.fileId, path: w.path, title: w.title },
          });
          break;
        case "folder":
          add({
            key: `folder:${w.path}`,
            kind: "folder",
            title: w.title ?? w.path.split("/").pop() ?? w.path,
            open: { path: w.path, title: w.title },
          });
          break;
        case "page":
          add({
            key: `page:${w.path}`,
            kind: "page",
            title: w.title ?? w.path,
            open: { path: w.path, title: w.title },
          });
          break;
        case "run":
          add({ key: `run:${w.runRef}`, kind: "run", title: w.title ?? w.runRef, id: w.runRef });
          break;
        case "approval":
          add({
            key: `approval:${w.approvalId}`,
            kind: "approval",
            title: w.title ?? w.approvalId,
            id: w.approvalId,
            widget: w,
          });
          break;
        default:
          break;
      }
    }
  }
  return [...found.values()];
}

const SUBAGENT_TOOLS = new Set(["Agent", "Task", "subagent", "task"]);

/** A subagent call seen in the thread: Claude `Agent`/`Task` or OpenCode `subagent`/`task`. */
export interface SessionSubagent {
  key: string;
  /** The spawning call id = the key of its log; only Claude calls (OpenCode ones have no log). */
  callId?: string;
  /** The event's summary (its description), else the tool name. */
  label: string;
  /** `agent · model` when the event reports them. */
  meta?: string;
  status: ChatToolEvent["status"];
}

/**
 * Subagent tool calls (`Agent`/`Task`/`subagent`/`task`) in `messages` (+ the live turn), once per
 * call (the latest status wins). The label is the summary. Exact names only — not `create_task`.
 * Only Claude calls have a log to open; an OpenCode `subagent` is one finished event.
 */
export function sessionSubagents(
  messages: ChatMessage[],
  live: ChatToolEvent[] = [],
): SessionSubagent[] {
  const found = new Map<string, SessionSubagent>();
  const events = [...messages.flatMap((m) => m.toolEvents ?? []), ...live];
  events.forEach((e, i) => {
    if (!SUBAGENT_TOOLS.has(e.name)) return;
    const key = e.callId ?? `${e.name}:${i}`;
    const prev = found.get(key);
    const meta = [e.agent, e.model].filter(Boolean).join(" · ") || prev?.meta;
    found.set(key, {
      key,
      ...(e.callId && (e.name === "Agent" || e.name === "Task") && { callId: e.callId }),
      label: e.summary ?? prev?.label ?? e.name,
      ...(meta && { meta }),
      status: e.status,
    });
  });
  return [...found.values()];
}

/** The log of the subagent spawned by `callId`: the live turn's first, else a persisted message's. */
export function subagentLog(
  messages: ChatMessage[],
  live: ChatSubagentLog[],
  callId: string,
): ChatSubagentLog | undefined {
  return (
    live.find((l) => l.callId === callId) ??
    messages.flatMap((m) => m.subagentLogs ?? []).find((l) => l.callId === callId)
  );
}

/**
 * A log's entries for display: a tool result arrives as its own `ok`/`error` entry after the
 * `started` one, so it settles the oldest still-open call of that name in place (one row per
 * call); a result with no open call keeps its own row.
 */
export function subagentSteps(entries: ChatSubagentEntry[]): ChatSubagentEntry[] {
  const steps: ChatSubagentEntry[] = [];
  for (const e of entries) {
    if (e.kind === "tool" && e.status !== "started") {
      const i = steps.findIndex(
        (s) => s.kind === "tool" && s.name === e.name && s.status === "started",
      );
      const open = steps[i];
      if (open?.kind === "tool") {
        steps[i] = { ...open, status: e.status };
        continue;
      }
    }
    steps.push(e);
  }
  return steps;
}
