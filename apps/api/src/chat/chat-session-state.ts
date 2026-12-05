import type { ChatSessionState, ChatSessionStatus, ChatTurnOutcome } from "@zibby/contracts";

/** The slice of conversation meta the status model reads. */
export interface SessionMetaView {
  lastTurnId?: string;
  lastOutcome?: ChatTurnOutcome;
  lastSeenTurnId?: string;
  runningSince?: string;
  queue?: readonly unknown[];
  queueHeld?: boolean;
}

/**
 * `running` while a turn is live; a session that never ran is `done`; a last turn that did
 * not end ok (or never recorded an end — process lost) is `error` until the next turn;
 * an ok turn is `waiting` until the operator has seen it, then `done`.
 */
export function deriveSessionStatus(meta: SessionMetaView, running: boolean): ChatSessionStatus {
  if (running) return "running";
  if (!meta.lastTurnId) return "done";
  if (meta.lastOutcome !== "done") return "error";
  return meta.lastTurnId !== meta.lastSeenTurnId ? "waiting" : "done";
}

/** The API shape of one session's state. */
export function toSessionState(
  meta: SessionMetaView & { conversationId: string },
  running: boolean,
): ChatSessionState {
  return {
    conversationId: meta.conversationId,
    status: deriveSessionStatus(meta, running),
    ...(running && meta.runningSince ? { runningSince: meta.runningSince } : {}),
    queuedCount: meta.queue?.length ?? 0,
    queueHeld: meta.queueHeld ?? false,
    ...(meta.lastOutcome ? { lastOutcome: meta.lastOutcome } : {}),
  };
}
