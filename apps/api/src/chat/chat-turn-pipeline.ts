import { randomUUID } from "node:crypto";
import {
  type ChatContextUsage,
  type ChatSubagentEntry,
  type ChatSubagentLog,
  type ChatToolEvent,
  appendSubagentEntry,
} from "@zibby/contracts";
import type { ChatTurnEvent } from "./chat-events.service";
import { type ChatStreamEvent, toolInputSummary } from "./chat-stream-parser";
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

/** Built-in tools that spawn a subagent: their call id keys the subagent's log. */
const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);

/** What a subagent call's input says about it: task label, subagent type and model. */
function subagentFields(input: unknown): Pick<ChatToolEvent, "summary" | "agent" | "model"> {
  const rec = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
  const summary = toolInputSummary(input);
  const agent = str(rec["subagent_type"]) ?? str(rec["agent"]);
  const model = str(rec["model"]);
  return {
    ...(summary ? { summary } : {}),
    ...(agent ? { agent } : {}),
    ...(model ? { model } : {}),
  };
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
  /** Each subagent's steps and output, keyed by the spawning Agent/Task call id. */
  subagentLogs: ChatSubagentLog[];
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
  private subagentLogs: ChatSubagentLog[] = [];
  /** Agent/Task calls seen (top-level or nested) → their tool event, resolved on the result. */
  private readonly subagentCalls = new Map<string, ChatToolEvent>();
  /** tool_use id → tool name of each subagent tool call (a result names its call only by id). */
  private readonly subagentToolNames = new Map<string, string>();
  /** Subagent tool calls still waiting for their result: tool_use id → owning subagent. */
  private readonly openSubagentSteps = new Map<string, string>();
  /** Agent/Task calls running in the background: their tool_result is the launch, not the end. */
  private readonly backgroundSubagents = new Set<string>();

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

  snapshot(): { text: string; toolEvents: ChatToolEvent[]; subagentLogs: ChatSubagentLog[] } {
    return { text: this.text, toolEvents: this.toolEvents, subagentLogs: this.subagentLogs };
  }

  result(): ChatTurnPipelineResult {
    return {
      text: this.text,
      toolEvents: this.toolEvents,
      sessionId: this.sessionId,
      error: this.error,
      sawResult: this.sawResult,
      compacted: this.compacted,
      subagentLogs: this.subagentLogs,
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

  /** A subagent spawn is announced `started` with its call id (= its log's key). */
  private startSubagent(
    id: string,
    name: string,
    fields: Pick<ChatToolEvent, "summary" | "agent" | "model">,
  ): void {
    const tool: ChatToolEvent = { name, status: "started", callId: id, ...fields };
    this.subagentCalls.set(id, tool);
    this.pushTool(tool);
  }

  /**
   * An Agent/Task call ended: its tool event turns ok/error (same callId). A tool_result
   * (`fromResult`) does not end a backgrounded call; its task notification does.
   */
  private finishSubagent(id: string, failed: boolean, fromResult = true): void {
    if (fromResult && this.backgroundSubagents.has(id)) return;
    const started = this.subagentCalls.get(id);
    if (started) this.pushTool({ ...started, status: failed ? "error" : "ok" });
  }

  /**
   * The turn is over: every Agent/Task call still `started` (a stopped/failed turn, or a
   * background agent whose notification never came) is resolved — `ok` on a clean finish,
   * `error` otherwise — so no persisted event stays "running" forever. Returns the tool events.
   */
  closeSubagents(failed: boolean): ChatToolEvent[] {
    const status = failed ? "error" : "ok";
    // Steps inside a subagent's log that never got a result get one, so none stays live.
    for (const [toolId, parentCallId] of this.openSubagentSteps) {
      const name = this.subagentToolNames.get(toolId) ?? "tool";
      this.pushSubagentEntry(parentCallId, { kind: "tool", name, status });
    }
    this.openSubagentSteps.clear();
    for (const [id, started] of this.subagentCalls) {
      const current = this.toolEvents.find((e) => e.callId === id);
      if (current?.status === "started")
        this.pushTool({ ...started, status: failed ? "error" : "ok" });
    }
    return this.toolEvents;
  }

  private pushSubagentEntry(parentCallId: string, entry: ChatSubagentEntry): void {
    this.subagentLogs = appendSubagentEntry(this.subagentLogs, parentCallId, entry);
    this.emit({ type: "subagent", parentCallId, entry });
  }

  private emit(
    event:
      | { type: "delta"; text: string }
      | { type: "tool"; tool: ChatToolEvent }
      | { type: "subagent"; parentCallId: string; entry: ChatSubagentEntry },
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
        // opencode reports a subagent call only once finished: one event, never `started`.
        if (this.deps.opencode && (name === "subagent" || name === "task")) {
          this.pushTool({
            name,
            status: event.failed ? "error" : "ok",
            callId: event.id,
            ...subagentFields(event.input),
          });
          break;
        }
        if (event.failed) {
          this.pushTool({ name, status: "error", callId: event.id });
          break;
        }
        // opencode reports a tool call only once it has finished, after the registry
        // already delivered create_task's result — that result is the event.
        if (this.deps.opencode && name === "create_task") break;
        if (SUBAGENT_TOOLS.has(event.name)) {
          this.startSubagent(event.id, event.name, subagentFields(event.input));
          break;
        }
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
      case "tool_result":
        this.finishSubagent(event.id, event.failed);
        break;
      case "subagent_background":
        this.backgroundSubagents.add(event.id);
        break;
      case "subagent_finished":
        this.finishSubagent(event.id, event.failed, false);
        break;
      case "subagent": {
        const { parentCallId, entry, toolId } = event;
        if (entry.kind === "tool" && toolId !== undefined) {
          this.subagentToolNames.set(toolId, entry.name);
          this.openSubagentSteps.set(toolId, parentCallId);
          // A nested spawn is also listed at the top level, so it can be opened on its own.
          if (SUBAGENT_TOOLS.has(entry.name))
            this.startSubagent(toolId, entry.name, entry.summary ? { summary: entry.summary } : {});
        }
        this.pushSubagentEntry(parentCallId, entry);
        break;
      }
      case "subagent_result": {
        this.openSubagentSteps.delete(event.toolId);
        const name = this.subagentToolNames.get(event.toolId) ?? "tool";
        this.pushSubagentEntry(event.parentCallId, {
          kind: "tool",
          name,
          status: event.failed ? "error" : "ok",
        });
        this.finishSubagent(event.toolId, event.failed);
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
