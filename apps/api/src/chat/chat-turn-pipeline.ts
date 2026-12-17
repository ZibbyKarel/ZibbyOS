import { randomUUID } from "node:crypto";
import type { ChatContextUsage, ChatToolEvent } from "@zibby/contracts";
import type { ChatTurnEvent } from "./chat-events.service";
import type { ChatStreamEvent } from "./chat-stream-parser";
import { type ChatCreateTaskMeta } from "./chat-tool-result.registry";
import { describeTarget } from "./chat-tools.service";

/**
 * Merge a newly emitted {@link ChatToolEvent} into the turn's accumulated (and
 * eventually persisted) list. When the event carries a `callId` that matches an
 * existing entry, it REPLACES that entry in place — this is how a `create_task`
 * two-phase dispatch (`started` → `ok`) collapses to a single persisted event
 * instead of leaving both the started and the finished announcement in the
 * transcript. An event without a matching `callId` (no correlation, or the
 * first sighting of one) is appended.
 */
export function mergeToolEvent(events: ChatToolEvent[], event: ChatToolEvent): ChatToolEvent[] {
  if (event.callId) {
    const index = events.findIndex((existing) => existing.callId === event.callId);
    if (index !== -1) {
      const next = events.slice();
      next[index] = event;
      return next;
    }
  }
  return [...events, event];
}

/**
 * Map a raw tool name (e.g. `mcp__zibby__create_task`) to its FIRST-phase inline
 * announcement, emitted the instant the `tool_use` stream line is parsed (i.e.
 * before the tool has actually run). `create_task` gets a `started` event carrying
 * `callId` — its enrichment (`target`/`runRef`/`taskId`/deep `href`) arrives later
 * as a second, correlated `ok` event once the registry delivers the structured
 * result (see {@link ChatTurnPipeline.emitCreateTaskOk}). Every other tool keeps the
 * single-phase behaviour: one `ok` event, no `callId`.
 */
export function describeToolStarted(rawName: string, callId: string): ChatToolEvent {
  const name = rawName.split("__").pop() ?? rawName;
  if (name === "create_task") {
    return { name, status: "started", callId, summary: "Spouštím úkol…" };
  }
  return { name, status: "ok" };
}

export interface ChatTurnPipelineDeps {
  conversationId: string;
  turnId: string;
  emit(event: ChatTurnEvent): void;
  /** One raw output line → normalized stream events (claude or opencode parser). */
  parseLine(line: string): ChatStreamEvent[];
  /** opencode reports tool calls only once finished: create_task's registry result is the event. */
  opencode?: boolean;
}

export interface ChatTurnPipelineResult {
  text: string;
  toolEvents: ChatToolEvent[];
  sessionId: string | null;
  error: string | null;
  /** The CLI's terminal `result` line (done or error) was seen. */
  sawResult: boolean;
  /** The CLI compacted the session during the turn (persist a `compact` divider). */
  compacted: boolean;
  /** Context fill of the turn's last top-level call (claude); absent when unknown. */
  usage?: ChatContextUsage;
}

/**
 * The state machine of one chat turn, lifted out of `ChatSessionService.runTurn` so the
 * same code drives a live pipe, a tailed output file and a replay after an API restart.
 * Emission can be switched off (replay) while the accumulated state keeps building.
 */
export class ChatTurnPipeline {
  private text = "";
  private toolEvents: ChatToolEvent[] = [];
  private sessionId: string | null = null;
  private error: string | null = null;
  private sawResult = false;
  private compacted = false;
  private lastUsage: { contextTokens: number; model?: string } | null = null;
  private contextWindows: Record<string, number> = {};
  private emitting = true;
  private liveStreamed = false;
  /** FIFO of `create_task` callIds awaiting their structured result, in `started` order. */
  private readonly pendingCreateTaskCallIds: string[] = [];

  constructor(private readonly deps: ChatTurnPipelineDeps) {}

  setEmit(enabled: boolean): void {
    this.emitting = enabled;
  }

  /** The opencode event server streams text live: whole `text` parts then only accumulate. */
  markLiveStreamed(): void {
    this.liveStreamed = true;
  }

  /** Record an error unless one is already set (timeout, spawn error, exit code). */
  setErrorIfNone(message: string): void {
    this.error = this.error ?? message;
  }

  feedLine(line: string): void {
    for (const event of this.deps.parseLine(line)) this.apply(event);
  }

  snapshot(): { text: string; toolEvents: ChatToolEvent[] } {
    return { text: this.text, toolEvents: this.toolEvents };
  }

  result(): ChatTurnPipelineResult {
    return {
      text: this.text,
      toolEvents: this.toolEvents,
      sessionId: this.sessionId,
      error: this.error,
      sawResult: this.sawResult,
      compacted: this.compacted,
      ...this.usageField(),
    };
  }

  /** Window of the last call's model, else the largest reported; nothing if either half is missing. */
  private usageField(): { usage?: ChatContextUsage } {
    const windows = this.contextWindows;
    const last = this.lastUsage;
    if (!last) return {};
    const window =
      (last.model ? windows[last.model] : undefined) ?? Math.max(0, ...Object.values(windows));
    return window > 0
      ? { usage: { contextTokens: last.contextTokens, contextWindow: window } }
      : {};
  }

  /** Pair a structured create_task result with the oldest pending callId and emit
   *  (+ persist-merge) the enriched `ok` event. */
  emitCreateTaskOk(result: ChatCreateTaskMeta): void {
    const callId = this.pendingCreateTaskCallIds.shift();
    const tool: ChatToolEvent = {
      name: "create_task",
      status: "ok",
      // `!== undefined` (not truthy) — a shifted "" callId (the parser's fallback
      // for a `tool_use` block with no id) must still round-trip so `mergeToolEvent`
      // can pair it with the started entry that also carries "".
      ...(callId !== undefined ? { callId } : {}),
      summary: `Spustil jsem úkol — ${describeTarget(result.target)}.`,
      // F8d (D17): `/activity/runs/<ref>` is the task archive; bare `/runs` stays a redirect shim.
      href: result.runRef ? `/activity/runs/${result.runRef}` : "/activity/runs",
      target: result.target,
      ...(result.runRef ? { runRef: result.runRef } : {}),
      taskId: result.taskId,
    };
    this.pushTool(tool);
  }

  /** `show_widget` / `publish_canvas`: the validated widget is its own tool event (unique callId). */
  addWidget(widget: NonNullable<ChatToolEvent["widget"]>): void {
    this.pushTool({ name: "show_widget", status: "ok", callId: `w-${randomUUID()}`, widget });
  }

  private pushTool(tool: ChatToolEvent): void {
    this.toolEvents = mergeToolEvent(this.toolEvents, tool);
    this.emit({ type: "tool", tool });
  }

  private emit(
    event: { type: "delta"; text: string } | { type: "tool"; tool: ChatToolEvent },
  ): void {
    if (!this.emitting) return;
    this.deps.emit({
      conversationId: this.deps.conversationId,
      turnId: this.deps.turnId,
      ...event,
    });
  }

  private apply(event: ChatStreamEvent): void {
    switch (event.type) {
      case "session":
        this.sessionId = event.sessionId;
        break;
      case "delta": {
        const text = event.block && this.text ? `\n\n${event.text}` : event.text;
        this.text += text;
        if (!this.liveStreamed) this.emit({ type: "delta", text });
        break;
      }
      case "tool": {
        const name = event.name.split("__").pop() ?? event.name;
        if (event.failed) {
          this.pushTool({ name, status: "error", callId: event.id });
          break;
        }
        // opencode reports a tool call only once it has finished, after the registry
        // already delivered create_task's result — that result is the event.
        if (this.deps.opencode && name === "create_task") break;
        // The widget itself is the event (emitted when the handler pushes it).
        if (
          name === "show_widget" ||
          name === "propose_pr_replies" ||
          name === "propose_downloads" ||
          name === "publish_canvas" ||
          name === "open_url" ||
          name === "show_file" ||
          name === "show_folder" ||
          name === "open_page" ||
          name === "set_canvas_params"
        )
          break;
        const tool = describeToolStarted(event.name, event.id);
        if (tool.status === "started") this.pendingCreateTaskCallIds.push(event.id);
        this.pushTool(tool);
        break;
      }
      case "usage":
        this.lastUsage = { contextTokens: event.contextTokens, model: event.model };
        break;
      case "compact":
        this.compacted = true;
        break;
      case "done":
        this.sawResult = true;
        if (event.text) this.text = event.text;
        if (event.contextWindows) this.contextWindows = event.contextWindows;
        break;
      case "error":
        this.sawResult = true;
        this.error = event.message;
        break;
    }
  }
}
