import { Injectable } from "@nestjs/common";
import { type Observable, Subject } from "rxjs";
import type {
  ChatContextUsage,
  ChatSubagentEntry,
  ChatSubagentLog,
  ChatToolEvent,
} from "@zibby/contracts";
import { classifyChatError } from "./chat-limit-error";

/**
 * A live event for one assistant turn, pushed as it is produced. Unlike the
 * invalidation-bus events on `/api/events`, these carry **content** (token deltas):
 * the dedicated chat SSE forwards them verbatim so the transcript renders
 * token-by-token. `delta` streams visible text; `tool` announces a dispatch; `subagent`
 * appends one step to the log of the subagent spawned by `parentCallId`; `done`
 * carries the final persisted message; `error` ends the turn (`errorKind: "limit"` +
 * optional `resetsAt` ISO when its message is a usage limit, set by {@link ChatEventsService.emit}).
 */
export type ChatTurnEvent =
  | { conversationId: string; turnId: string; type: "delta"; text: string }
  | { conversationId: string; turnId: string; type: "tool"; tool: ChatToolEvent }
  | {
      conversationId: string;
      turnId: string;
      type: "subagent";
      parentCallId: string;
      entry: ChatSubagentEntry;
    }
  | { conversationId: string; turnId: string; type: "done"; text: string; usage?: ChatContextUsage }
  /** Replayed first to a (re)connecting stream: what the running turn has produced so far. */
  | {
      conversationId: string;
      turnId: string;
      type: "snapshot";
      text: string;
      toolEvents: ChatToolEvent[];
      subagentLogs: ChatSubagentLog[];
      startedAt: string;
    }
  | {
      conversationId: string;
      turnId: string;
      type: "error";
      message: string;
      errorKind?: "limit";
      resetsAt?: string;
    };

/**
 * The push source for live chat tokens — the {@link ActivityEventsService} twin, but
 * content-carrying. The session service calls {@link emit} for every parsed stream
 * event; the chat SSE controller filters {@link stream} by `conversationId` and
 * forwards each event as a `MessageEvent`. In-memory + ephemeral: the durable record
 * is the JSONL transcript, so a dropped connection just refetches the transcript.
 */
@Injectable()
export class ChatEventsService {
  private readonly subject = new Subject<ChatTurnEvent>();

  /** Every turn error passes here, so a usage limit is classified once for all engines and paths. */
  emit(event: ChatTurnEvent): void {
    const limit = event.type === "error" ? classifyChatError(event.message) : null;
    if (event.type === "error" && limit) {
      const { kind, resetsAt } = limit;
      this.subject.next({ ...event, errorKind: kind, ...(resetsAt && { resetsAt }) });
      return;
    }
    this.subject.next(event);
  }

  stream(): Observable<ChatTurnEvent> {
    return this.subject.asObservable();
  }
}
