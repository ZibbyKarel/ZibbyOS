"use client";

import {
  CHAT_MODELS,
  type ChatCommand,
  type ChatMentionTarget,
  type ChatMessage,
  type ChatModel,
  type ChatQueuedMessage,
  type TaskTarget,
} from "@zibby/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ScopeKind } from "../../tasks/components/CommandLine/CommandLine";
import type { TaskAttachmentSet } from "../../tasks/components/TaskAttachments";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { openWidget } from "../../zibby/widgets/openWidget";
import { useLogMode } from "../../runs/useLogMode";
import { useChat } from "../ChatContext";
import { apiErrorMessage } from "../../../state/apiErrorMessage";
import { useMarkChatSeenMutation } from "../mutations/useMarkChatSeenMutation";
import { useInvalidateChatQueue } from "../mutations/useInvalidateChatQueue";
import { useRemoveQueuedMessageMutation } from "../mutations/useRemoveQueuedMessageMutation";
import { useResumeChatQueueMutation } from "../mutations/useResumeChatQueueMutation";
import { useRunChatCommandMutation } from "../mutations/useRunChatCommandMutation";
import { useSendChatMessageMutation } from "../mutations/useSendChatMessageMutation";
import { useStopChatTurnMutation } from "../mutations/useStopChatTurnMutation";
import { useChatCommandsQuery } from "../queries/useChatCommandsQuery";
import { useChatMemoryFilesQuery } from "../queries/useChatMemoryFilesQuery";
import { useChatQueueQuery } from "../queries/useChatQueueQuery";
import {
  getChatTranscriptRootQueryKey,
  useChatTranscriptQuery,
} from "../queries/useChatTranscriptQuery";
import { BUILTIN_DESCRIPTION_KEYS, UNAVAILABLE_REASON_KEYS, routeSlash } from "../slashCommands";
import { useChatSessionRestore } from "./useChatSessionRestore";
import { type ChatStreamState, type CompletedTurn, useChatStream } from "./useChatStream";

/** D-020 — every kind `CommandLine`'s `multipleTargets` mention picker ever
 *  produces (agent/workflow/department, mirrors `ChatMentionTargetSchema`) — the
 *  runtime shape `send`'s `mentions` argument always carries. */
function isMentionTarget(target: TaskTarget): target is ChatMentionTarget {
  return target.kind === "agent" || target.kind === "workflow" || target.kind === "department";
}

const NO_COMMANDS: ChatCommand[] = [];

export interface ChatDockOptions {
  /** A turn finished (terminal `done`) and was appended to the transcript. */
  onTurnComplete?: (turn: CompletedTurn) => void;
  /** A turn failed (terminal `error`); the error line was appended to the transcript. */
  onTurnError?: (message: string) => void;
}

export interface ChatDockEngine {
  /** The live SSE stream for the in-flight assistant turn. */
  stream: ChatStreamState;
  /** A turn is in flight: from send (`isPending`) through the terminal `done`/`error`. Display only: it never blocks sending. */
  thinking: boolean;
  /** The composer's `/` commands (builtins, then custom) with their availability on the conversation's engine. */
  commands: ChatCommand[];
  /** Messages waiting behind the running turn (server queue plus the just-queued one). */
  queued: ChatQueuedMessage[];
  /** The queue is held (after a stop / error): nothing auto-sends until `resumeQueue`. */
  queueHeld: boolean;
  /** Stop the running turn. */
  stop: () => void;
  /** Drop one queued message. */
  removeQueued: (turnId: string) => void;
  /** Release a held queue (starts its first message). */
  resumeQueue: () => void;
  /**
   * D-020 — send one operator turn. A leading `/command` is routed first (see `routeSlash`):
   * `server` commands run through the API, `client` ones (`/model`, `/memory`, `/help`) never
   * leave the browser, an unavailable one answers with its reason, everything else is a normal
   * turn. A send while a turn runs is queued by the server. `mentions` is the composer's picked list of
   * `@`-addressed units (0–8); when absent/empty the dock's explicit scope
   * (`dockTarget`, O-20) applies as the sole mention; when both are empty the
   * the classifier routes. `attachments`, when its upload produced a set,
   * rides as `attachmentSetId`. Returns the id of the optimistic user message (so a
   * host can annotate it, e.g. voice vs typed), or `undefined` when nothing was sent.
   */
  send: (
    text: string,
    mentions?: TaskTarget[],
    attachments?: TaskAttachmentSet,
  ) => string | undefined;
  /** The composer's `#`-tagged team/project/company — a scope for the turn, not a target. */
  setScope: (kind: ScopeKind, id: string | undefined) => void;
  /** The composer's `/`-picked skills for the turn, in typed order. */
  setSkillIds: (skillIds: string[]) => void;
  /** The subagent (its spawning call id) whose log the thread shows; `null` = the main thread. */
  activeSubagent: string | null;
  /** Open a subagent's log (`null` = back to the main thread). Resets with the conversation. */
  setActiveSubagent: (callId: string | null) => void;
}

/**
 * The chat engine (ZB-12), owned by the Zibby overlay host — the one owner of the conversation stream
 * app-wide. It reuses the engine the retired `/chat` page ran on unchanged
 * (`useChatStream` over `GET /api/chat/stream`, `useSendChatMessageMutation`,
 * the `claude --resume` conversation id from {@link ChatProvider}), so mounting
 * it exactly once — in the shell's `ZibbyHost` overlay — keeps a single EventSource.
 *
 * Also owns the reload hydration the `/chat` screen used to do: on a full page
 * reload the provider's in-memory transcript is gone, so the durable copy
 * (`GET /api/chat/transcript`, queried with no `conversationId` — always the
 * server's one active thread, never whatever `ChatContext` currently holds;
 * see the query call below) is read back once per mount. The `hydratedFor`
 * ref makes the seed one-shot so it never clobbers live or optimistic turns
 * already in state.
 *
 * Voice lives in `features/zibby/voice` (`useZibbyVoice`): the host feeds spoken utterances to
 * `send` through the composer and reads completed turns aloud from `onTurnComplete`.
 */
export function useChatDock(options: ChatDockOptions = {}): ChatDockEngine {
  // Latest-callback refs: the host's callbacks change identity every render, the
  // stream hook's handlers must not.
  const onTurnCompleteRef = useRef(options.onTurnComplete);
  const onTurnErrorRef = useRef(options.onTurnError);
  useEffect(() => {
    onTurnCompleteRef.current = options.onTurnComplete;
    onTurnErrorRef.current = options.onTurnError;
  });

  const {
    conversationId,
    dockOpen,
    ensureConversation,
    setMessages,
    dockTarget,
    about,
    model,
    setModel,
    openFile,
    openFolder,
    openWeb,
    openPage,
    openCanvas,
  } = useChat();
  const phone = useIsPhone();
  const t = useTranslations("chat.commands");
  const invalidateQueue = useInvalidateChatQueue();
  const queryClient = useQueryClient();
  // A finished turn may have switched the conversation's engine: re-read the transcript so the
  // command availability follows (hydration is one-shot, so this never replaces the thread).
  const refreshEngine = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: getChatTranscriptRootQueryKey() }),
    [queryClient],
  );

  // The `#`/`/` tags are not part of `CommandLine.onSubmit`'s signature, so they
  // ride in their own state, cleared after every send (see `send`).
  const [tags, setTags] = useState<{
    teamId?: string;
    projectId?: string;
    companyId?: string;
    skillIds?: string[];
  }>({});

  // Deliberately NOT `conversationId ?? undefined`: `ChatContext`'s `open()`
  // mints a conversation id client-side, synchronously, the moment the
  // overlay is summoned — which can (and does, reliably under Playwright's fast
  // synthetic input) race ahead of this query's own network round trip. Once
  // the query key stopped being `undefined`, the fetch it's keyed on stops
  // resolving the server's *active* thread and starts asking for that specific
  // (possibly brand new, empty) id instead — silently losing whatever the
  // active thread actually had (e.g. a briefing an overnight automation just
  // appended). Querying with `undefined` unconditionally sidesteps the race
  // entirely: every mount resolves the server's one authoritative active
  // thread (this is a single-thread MVP — `ChatTranscriptStore`'s own
  // docblock), and the hydration effect below then adopts whatever id comes
  // back, overwriting any client-minted placeholder.
  const transcriptQuery = useChatTranscriptQuery(undefined);
  const transcript = transcriptQuery.data;

  // Once hydration has settled without producing a thread (no active thread on
  // the server yet, or the read failed), mint one locally — otherwise a turn
  // typed into the composer before the overlay was ever summoned would
  // hit `send`'s `!conversationId` guard and be dropped silently. Minting only
  // AFTER the query settles keeps the race described above closed.
  const hydrationSettled = transcriptQuery.isSuccess || transcriptQuery.isError;
  useEffect(() => {
    if (hydrationSettled && !transcript) ensureConversation();
  }, [hydrationSettled, transcript, ensureConversation]);
  // One-shot reopen restore: the stored thread (or the server's active one) + mark seen.
  useChatSessionRestore(transcript);

  // A reply that lands in the open, visible thread is seen as it arrives; a closed overlay is not
  // watching, so that reply stays `waiting` until opened. Refs keep the stream handlers stable.
  const markSeen = useMarkChatSeenMutation();
  const markSeenRef = useRef(markSeen.mutate);
  const dockOpenRef = useRef(dockOpen);
  useEffect(() => {
    markSeenRef.current = markSeen.mutate;
    dockOpenRef.current = dockOpen;
  });

  const appendAssistant = useCallback(
    (turn: CompletedTurn) => {
      const { turnId, text, toolEvents, usage, subagentLogs } = turn;
      onTurnCompleteRef.current?.(turn);
      if (conversationId && dockOpenRef.current) {
        markSeenRef.current({ params: { conversationId } });
      }
      // The server may have started the next queued message (or held the queue).
      if (conversationId) invalidateQueue(conversationId);
      refreshEngine();
      if (!text && toolEvents.length === 0) return;
      setMessages((prev) => [
        // A resumed turn may already be in the loaded transcript (finished meanwhile).
        ...prev.filter((m) => m.id !== turnId),
        {
          id: turnId,
          role: "assistant",
          text,
          at: new Date().toISOString(),
          ...(toolEvents.length > 0 ? { toolEvents } : {}),
          ...(usage && { usage }),
          ...(subagentLogs && { subagentLogs }),
        },
      ]);
    },
    [setMessages, conversationId, invalidateQueue, refreshEngine],
  );

  const appendError = useCallback(
    (message: string, limit?: Pick<ChatMessage, "errorKind" | "resetsAt">) => {
      onTurnErrorRef.current?.(message);
      if (conversationId) invalidateQueue(conversationId);
      refreshEngine();
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${crypto.randomUUID()}`,
          role: "assistant",
          text: message,
          at: new Date().toISOString(),
          ...limit,
        },
      ]);
    },
    [setMessages, conversationId, invalidateQueue, refreshEngine],
  );

  const stream = useChatStream(conversationId, {
    onComplete: appendAssistant,
    onError: appendError,
    // A live "show" opens the right panel right away (no split on phone); the card stays as history.
    onWidget: (widget) => {
      if (!phone) openWidget({ openFile, openFolder, openWeb, openPage, openCanvas }, widget);
    },
  });

  const sendMessage = useSendChatMessageMutation();
  const runCommand = useRunChatCommandMutation();
  const stopTurn = useStopChatTurnMutation();
  const removeQueuedMessage = useRemoveQueuedMessageMutation();
  const resumeQueueMutation = useResumeChatQueueMutation();
  const thinking = sendMessage.isPending || stream.streaming;

  const engine = transcript?.sessionEngine ?? "claude";
  const commands = useChatCommandsQuery(engine, tags.projectId).data ?? NO_COMMANDS;
  const memoryFiles = useChatMemoryFilesQuery(tags.projectId);

  // ---- queue ---------------------------------------------------------------------------------
  // The server's queue is the truth; a message the server just answered `queued` is shown at once,
  // until the next queue read supersedes it (`base` is the read it was added on top of).
  const queueData = useChatQueueQuery(conversationId).data;
  const [justQueued, setJustQueued] = useState<{
    base: unknown;
    entries: ChatQueuedMessage[];
  }>({ base: undefined, entries: [] });
  const queued = useMemo(() => {
    const server = queueData?.queue ?? [];
    if (justQueued.base !== queueData) return server;
    const known = new Set(server.map((q) => q.turnId));
    return [...server, ...justQueued.entries.filter((q) => !known.has(q.turnId))];
  }, [queueData, justQueued]);
  const queueHeld = queueData?.held ?? false;

  // A queued message that left the queue was handed to the engine: it now belongs in the thread.
  const knownQueued = useRef(new Map<string, ChatQueuedMessage>());
  useEffect(() => {
    knownQueued.current = new Map();
  }, [conversationId]);
  useEffect(() => {
    if (!queueData) return;
    const known = knownQueued.current;
    const present = new Set(queueData.queue.map((q) => q.turnId));
    const started = [...known.values()].filter((q) => !present.has(q.turnId));
    for (const q of started) known.delete(q.turnId);
    for (const q of queueData.queue) known.set(q.turnId, q);
    if (started.length > 0) {
      setMessages((prev) => [
        ...prev,
        ...started.map(
          // `u-` like every client-side user turn: the bare turnId is the reply's id (appendAssistant).
          (q): ChatMessage => ({ id: `u-${q.turnId}`, role: "user", text: q.text, at: q.at }),
        ),
      ]);
    }
  }, [queueData, setMessages]);

  const stop = useCallback(() => {
    if (conversationId) stopTurn.mutate({ params: { conversationId } });
  }, [conversationId, stopTurn]);
  const removeQueued = useCallback(
    (turnId: string) => {
      if (!conversationId) return;
      knownQueued.current.delete(turnId);
      setJustQueued((prev) => ({
        ...prev,
        entries: prev.entries.filter((q) => q.turnId !== turnId),
      }));
      removeQueuedMessage.mutate({ params: { conversationId, turnId } });
    },
    [conversationId, removeQueuedMessage],
  );
  const resumeQueue = useCallback(() => {
    if (conversationId) resumeQueueMutation.mutate({ params: { conversationId } });
  }, [conversationId, resumeQueueMutation]);

  const setScope = useCallback(
    (kind: ScopeKind, id: string | undefined) => setTags((p) => ({ ...p, [`${kind}Id`]: id })),
    [],
  );
  const setSkillIds = useCallback((ids: string[]) => setTags((p) => ({ ...p, skillIds: ids })), []);

  // Tagged with its conversation, so a new / switched conversation is back on the main thread.
  const [openSubagent, setOpenSubagent] = useState<{
    conversationId: string | null;
    callId: string;
  } | null>(null);
  const activeSubagent =
    openSubagent && openSubagent.conversationId === conversationId ? openSubagent.callId : null;
  const setActiveSubagent = useCallback(
    (callId: string | null) => setOpenSubagent(callId ? { conversationId, callId } : null),
    [conversationId],
  );

  /** A reply that never leaves the browser (and is not persisted): a command's local answer. */
  const appendLocal = useCallback(
    (text: string, typed?: string) => {
      const at = new Date().toISOString();
      setMessages((prev) => [
        ...prev,
        ...(typed
          ? [{ id: `u-${crypto.randomUUID()}`, role: "user" as const, text: typed, at }]
          : []),
        { id: `local-${crypto.randomUUID()}`, role: "assistant", text, at },
      ]);
    },
    [setMessages],
  );

  const describe = useCallback(
    (command: ChatCommand) => {
      const key =
        command.source === "builtin" && command.name in BUILTIN_DESCRIPTION_KEYS
          ? BUILTIN_DESCRIPTION_KEYS[command.name as keyof typeof BUILTIN_DESCRIPTION_KEYS]
          : undefined;
      return key ? t(key) : command.description;
    },
    [t],
  );
  const explainReason = useCallback(
    (reason: string | undefined) => {
      if (!reason) return "";
      const key =
        UNAVAILABLE_REASON_KEYS[reason.replace(/\.$/, "") as keyof typeof UNAVAILABLE_REASON_KEYS];
      return key ? t(key) : reason;
    },
    [t],
  );

  const [logMode, setLogMode] = useLogMode();

  /** The client-side commands: answered or acted on locally, no turn is sent. */
  const runClientCommand = useCallback(
    (command: ChatCommand, args: string, typed: string) => {
      const models = CHAT_MODELS.join(", ");
      switch (command.name) {
        case "model": {
          if (!args) return appendLocal(t("modelCurrent", { model, models }), typed);
          const next = CHAT_MODELS.find((m): m is ChatModel => m === args.toLowerCase());
          if (!next) return appendLocal(t("modelUnknown", { model: args, models }), typed);
          setModel(next);
          return appendLocal(t("modelChanged", { model: next }), typed);
        }
        case "memory":
          return void memoryFiles
            .refetch()
            .then((result) => result.data?.files ?? [])
            .catch(() => [])
            .then(([first]) => {
              if (first) openFile({ fileId: first.fileId, path: first.path, title: first.title });
              else appendLocal(t("memoryNone"), typed);
            });
        case "focus":
          return setLogMode(logMode === "focus" ? "full" : "focus");
        case "help": {
          const lines = commands.map((c) => {
            const usage = `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}`;
            const note = c.available ? describe(c) : explainReason(c.unavailableReason);
            return `- \`${usage}\`${note ? ` — ${note}` : ""}`;
          });
          return appendLocal([t("helpTitle"), ...lines].join("\n"), typed);
        }
        default:
          return undefined;
      }
    },
    [
      appendLocal,
      commands,
      describe,
      explainReason,
      logMode,
      memoryFiles,
      model,
      openFile,
      setLogMode,
      setModel,
      t,
    ],
  );

  const send = useCallback(
    (text: string, mentions?: TaskTarget[], attachments?: TaskAttachmentSet) => {
      if (!conversationId) return undefined;

      const routed = routeSlash(text, commands);
      const { command } = routed;
      if (command && routed.route === "blocked") {
        appendLocal(
          t("blocked", { name: command.name, reason: explainReason(command.unavailableReason) }),
          text,
        );
        return undefined;
      }
      if (command && routed.route === "server") {
        const { args } = routed;
        runCommand.mutate(
          { params: { conversationId, name: command.name }, body: args ? { args } : {} },
          {
            onSuccess: () => {
              setMessages([]);
              setOpenSubagent(null);
            },
            // The draft is already gone from the composer: echo it and say why it did not run.
            onError: (error) =>
              appendLocal(
                (error as { status?: number }).status === 409
                  ? t("clearBusy")
                  : (apiErrorMessage(error) ?? t("commandFailed", { name: command.name })),
                text,
              ),
          },
        );
        return undefined;
      }
      if (command && routed.route === "client") {
        runClientCommand(command, routed.args ?? "", text);
        return undefined;
      }

      // D-020: an empty/absent mentions list falls back to the dock's explicit
      // scope (O-20) as the sole mention — mirrors the old single-`target`
      // fallback, just generalised to a list. `CommandLine`'s picker only ever
      // produces agent/workflow/department targets, so this narrows safely.
      const effectiveMentions = (
        mentions && mentions.length > 0 ? mentions : dockTarget ? [dockTarget] : []
      ).filter(isMentionTarget);
      const messageId = `u-${crypto.randomUUID()}`;
      setMessages((prev) => [
        ...prev,
        { id: messageId, role: "user", text, at: new Date().toISOString() },
      ]);
      sendMessage.mutate(
        {
          body: {
            conversationId,
            text,
            model,
            ...(effectiveMentions.length > 0 ? { mentions: effectiveMentions } : {}),
            ...(attachments?.attachmentSetId
              ? { attachmentSetId: attachments.attachmentSetId }
              : {}),
            ...(tags.teamId ? { teamId: tags.teamId } : {}),
            ...(tags.projectId ? { projectId: tags.projectId } : {}),
            ...(tags.companyId ? { companyId: tags.companyId } : {}),
            ...(tags.skillIds?.length ? { skillIds: tags.skillIds } : {}),
            ...(about ? { about } : {}),
          },
        },
        {
          onSuccess: (response) => {
            if (response.status !== 201 || !response.body.queued) return;
            // Waiting behind the running turn: it belongs in the queue strip, not the thread yet.
            const entry: ChatQueuedMessage = {
              turnId: response.body.turnId,
              text,
              at: new Date().toISOString(),
            };
            knownQueued.current.set(entry.turnId, entry);
            setMessages((prev) => prev.filter((m) => m.id !== messageId));
            setJustQueued((prev) => ({
              base: queueData,
              entries: [...(prev.base === queueData ? prev.entries : []), entry],
            }));
            invalidateQueue(conversationId);
          },
        },
      );
      // Tags are one-turn (ported from PR #69).
      setTags({});
      return messageId;
    },
    [
      conversationId,
      commands,
      dockTarget,
      about,
      model,
      setMessages,
      sendMessage,
      runCommand,
      runClientCommand,
      appendLocal,
      explainReason,
      invalidateQueue,
      queueData,
      tags,
      t,
    ],
  );

  return {
    stream,
    thinking,
    commands,
    queued,
    queueHeld,
    stop,
    removeQueued,
    resumeQueue,
    send,
    setScope,
    setSkillIds,
    activeSubagent,
    setActiveSubagent,
  };
}
