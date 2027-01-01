"use client";

import type { CompletedTurn } from "../chat/hooks/useChatStream";
import type { ChatMessage, TaskTarget } from "@zibby/contracts";
import {
  Button,
  CanvasCard,
  Kbd,
  ZIBBY_OVERLAY_HISTORY_DEFAULT_PX,
  ZIBBY_OVERLAY_HISTORY_MAX_PX,
  ZIBBY_OVERLAY_HISTORY_MIN_PX,
  ZIBBY_OVERLAY_SIDE_RATIO_DEFAULT,
  ZibbyIconButton,
  ZibbyOrb,
  ZibbyOverlay,
  ZibbySessionBreadcrumb,
  ZibbySuggestions,
  ZibbyToast,
  ZibbyVoiceDock,
  useResolvedTheme,
} from "@zibby/design-system";
import { useLocale, useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useIsPhone } from "../../hooks/useIsPhone";
import { canvasUrls } from "../canvas/canvasUrl";
import type { CanvasKeyPayload } from "../canvas/useCanvasBridge";
import { useApiUnreachable } from "../runs";
import { type OpenCanvas, useChat } from "../chat/ChatContext";
import { chatSelection } from "../chat/chatDetail";
import type { ChatMessageOrigin } from "../chat/components/ChatMessage";
import { useChatDock } from "../chat/hooks/useChatDock";
import type { CommandLineHandle } from "../tasks/components/CommandLine/CommandLine";
import type { TaskAttachmentSet } from "../tasks/components/TaskAttachments";
import { ZibbyCanvasPanel } from "./ZibbyCanvasPanel";
import { ZibbyComposePanel } from "./ZibbyComposePanel";
import { ZibbyDetailPanel } from "./ZibbyDetailPanel";
import { ZibbyFilePanel } from "./ZibbyFilePanel";
import { ZibbyFolderPanel } from "./ZibbyFolderPanel";
import { ZibbyPagePanel } from "./ZibbyPagePanel";
import { ZibbyBrowserPanel } from "./ZibbyBrowserPanel";
import { ZibbyWebPanel } from "./ZibbyWebPanel";
import { useApprovalsQuery } from "../approvals";
import {
  type SessionArtifact,
  isBrowserToolEvent,
  sessionArtifacts,
  sessionSubagents,
  subagentLog,
} from "./sessionArtifacts";
import { ZibbySession, latestContextUsage } from "./session/ZibbySession";
import { getDesktopWeb } from "../web/desktopWeb";
import { ZibbyContextChips } from "./composer/ZibbyContextChips";
import { ZibbyComposer } from "./composer/ZibbyComposer";
import { useZibbyConversations } from "./conversations";
import { ZibbyOverlayFooter } from "./footer/ZibbyOverlayFooter";
import { ZibbyHistory } from "./history/ZibbyHistory";
import { readOrbOrigin } from "./hooks/orbOrigin";
import { useOnline } from "./hooks/useOnline";
import { useTransientFlag } from "./hooks/useTransientFlag";
import { ZIBBY_PATH_MIME, parseDraggedPaths, pathAbout } from "./folderDrag";
import { useWindowFileDrag } from "./hooks/useWindowFileDrag";
import { type NewTaskPreset, useNewTaskRedirect } from "../tasks";
import { useZibbyCreateTask } from "./hooks/useZibbyCreateTask";
import { useZibbySummon } from "./hooks/useZibbySummon";
import { usePublishZibbyLive } from "./live/ZibbyLiveContext";
import { ZibbyThread } from "./thread/ZibbyThread";
import { ZibbyOverlayHeaderActions, ZibbyOverlayPresence } from "./topbar/ZibbyOverlayHeader";
import {
  DROP_LABEL_KEY,
  ZIBBY_VOICE_MESSAGE_KEYS,
  type ZibbyOverlayPhase,
  deriveOrbState,
  orbStateLabelKey,
} from "./voice/orbState";
import { orbStateTone } from "./voice/orbTone";
import { useSpaceToTalk } from "./voice/useSpaceToTalk";
import { type ZibbyVoice, useZibbyVoice } from "./voice/useZibbyVoice";

export enum ZibbyHostTestId {
  /** The state label in the header presence. */
  Status = "zibby-host-status",
  /** Voice dock: send the utterance now (when there is no key to release). */
  VoiceSend = "zibby-host-voice-send",
  VoiceCancel = "zibby-host-voice-cancel",
  /** Header button that brings a hidden session panel back. */
  SessionShow = "zibby-host-session-show",
}

/** Attachments per message (the server's upload limit). */
export const MAX_ATTACHED_FILES = 10;
/**
 * localStorage key of the side panel's share of the overlay width. `.v2`: the detail now opens
 * in place of the session panel with the history expanded, so ratios stored for the old layout
 * (history forced to its strip) would open it too wide.
 */
const CANVAS_RATIO_KEY = "zibby.side.ratio.v2";

/** localStorage key of the history panel's open state (desktop only; default open). */
const HISTORY_OPEN_KEY = "zibby.history.open";

/** localStorage key of the history panel's width in px (desktop only). */
const HISTORY_WIDTH_KEY = "zibby.chatHistoryWidth";

const clampHistoryWidth = (n: number) =>
  Math.min(ZIBBY_OVERLAY_HISTORY_MAX_PX, Math.max(ZIBBY_OVERLAY_HISTORY_MIN_PX, n));

function readHistoryWidth(): number {
  try {
    const n = Number(window.localStorage.getItem(HISTORY_WIDTH_KEY));
    return Number.isFinite(n) && n > 0 ? clampHistoryWidth(n) : ZIBBY_OVERLAY_HISTORY_DEFAULT_PX;
  } catch {
    return ZIBBY_OVERLAY_HISTORY_DEFAULT_PX;
  }
}

function readHistoryPref(): string | null {
  try {
    return window.localStorage.getItem(HISTORY_OPEN_KEY);
  } catch {
    return null;
  }
}

function readHistoryOpen(): boolean {
  return readHistoryPref() !== "false";
}

function readCanvasRatio(): number {
  try {
    const n = Number(window.localStorage.getItem(CANVAS_RATIO_KEY));
    return n > 0 && n < 1 ? n : ZIBBY_OVERLAY_SIDE_RATIO_DEFAULT;
  } catch {
    return ZIBBY_OVERLAY_SIDE_RATIO_DEFAULT;
  }
}

/** The part of a keydown the overlay shortcuts look at (a `KeyboardEvent` or a bridge `z:key`). */
type HostKey = Pick<KeyboardEvent, "key" | "code" | "altKey" | "metaKey" | "ctrlKey" | "shiftKey">;

/** The newest `canvas` widget in the thread (tool events are in order, newest last), optionally of one canvas. */
function latestCanvasWidget(messages: ChatMessage[], id?: string) {
  for (const m of [...messages].reverse()) {
    for (const e of [...(m.toolEvents ?? [])].reverse()) {
      if (e.widget?.kind === "canvas" && (id === undefined || e.widget.id === id)) return e.widget;
    }
  }
  return null;
}

/** A pinned item's breadcrumb title. */
function pinnedTitle(a: SessionArtifact, browserLabel: string): string {
  return a.kind === "browser" ? browserLabel : a.title;
}

/** How long the orb shows `done` / `error` after a turn ends. */
const TRANSIENT_MS = 1500;

/**
 * The Zibby overlay, mounted once in `AppShell` inside `ChatProvider` — it replaces the old chat
 * dock and OWNS the chat engine ({@link useChatDock}: the one and only mount app-wide, hence the
 * single SSE `EventSource`), the voice engine, the conversation history, the summon hotkey and
 * the window-level file-drag listener, and assembles the DS `ZibbyOverlay` frame from them.
 *
 * - **Open state** is `ChatContext.dockOpen` (`open()` / `openAbout()` from any screen keep
 *   working). Closes on a route change (cards and links in the thread navigate).
 * - **Summon:** the global hotkey — tap toggles, hold talks (see {@link useZibbySummon}); the
 *   header chip; any file dragged over the closed app. Flight origin = the header Zibby section orb.
 * - **Orb state** is derived (see `deriveOrbState`) from the overlay phase, the mic, the in-flight
 *   turn (+ its latest live tool event), speech, an `approvals` widget awaiting the operator
 *   (`needsDecision`), a 1.5 s `done` after a dispatch / `error` after a failure, offline
 *   (`paused`) and file dragging. It is also published to the header chip.
 * - **Voice:** Space (bare, outside text fields) is push-to-talk while the overlay is open; an
 *   utterance is sent as a message at once — through the composer, so pending attachments ride
 *   along (when the composer's submit is blocked, e.g. a turn is in flight, the words land in its
 *   draft instead of being lost). Completed replies are read aloud unless voice is off; Space /
 *   PTT interrupts. Hands-free listens continuously: it starts when the overlay opens in hands-free and re-arms
 *   after every utterance and after every spoken reply (the mic is off only while Zibby speaks).
 *   Switching to push-to-talk or closing the overlay stops it.
 */
export function ZibbyHost() {
  const t = useTranslations("zibby");
  const tVoice = useTranslations("zibbyVoice");
  const tApiDown = useTranslations("apiDown");
  const apiDown = useApiUnreachable();
  const tConversations = useTranslations("zibbyConversations");
  const compact = useIsPhone();
  const pathname = usePathname();
  const historyId = useId();
  const {
    dockOpen,
    setDockOpen,
    open,
    dockTarget,
    setDockTarget,
    about,
    setAbout,
    messages,
    model,
    setModel,
    canvas,
    canvasMode,
    openCanvas,
    closeCanvas,
    web,
    openWeb,
    closeWeb,
    browser,
    openBrowser,
    closeBrowser,
    file,
    openFile,
    closeFile,
    folder,
    openFolder,
    closeFolder,
    page,
    openPage,
    closePage,
    detail,
    openDetail,
    closeDetail,
    compose,
    openCompose,
    closeCompose,
    setCanvasMode,
    initialText,
    setInitialText,
  } = useChat();

  // ---- overlay state --------------------------------------------------------------------
  const [phase, setPhase] = useState<ZibbyOverlayPhase>("closed");
  // Desktop: open by default, remembered across sessions. Phone: closed (the panel would cover the thread).
  const [historyOpen, setHistoryOpenState] = useState(() => !compact && readHistoryOpen());
  // `compact` can flip after hydration: without a stored preference the default follows it.
  const [seenCompact, setSeenCompact] = useState(compact);
  if (seenCompact !== compact) {
    setSeenCompact(compact);
    if (readHistoryPref() === null) setHistoryOpenState(!compact);
  }
  const historyOpenRef = useRef(historyOpen);
  useEffect(() => {
    historyOpenRef.current = historyOpen;
  });
  /** A deliberate toggle by the operator — remembered on desktop. */
  const setHistoryOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const value = typeof next === "function" ? next(historyOpenRef.current) : next;
      historyOpenRef.current = value;
      setHistoryOpenState(value);
      if (compact) return;
      try {
        window.localStorage.setItem(HISTORY_OPEN_KEY, String(value));
      } catch {
        // Storage unavailable (private mode) — the choice just doesn't persist.
      }
    },
    [compact],
  );
  const [historyWidth, setHistoryWidthState] = useState(readHistoryWidth);
  const setHistoryWidth = useCallback((px: number) => {
    const value = clampHistoryWidth(px);
    setHistoryWidthState(value);
    try {
      window.localStorage.setItem(HISTORY_WIDTH_KEY, String(value));
    } catch {
      // Storage unavailable (private mode) — the width just doesn't persist.
    }
  }, []);
  const [dragging, setDragging] = useState(false);
  const [injectedFiles, setInjectedFiles] = useState<File[] | undefined>(undefined);
  const [injectedText, setInjectedText] = useState<string | undefined>(undefined);
  /** Voice / typed origin of the user turns sent in this session (a persisted turn has none). */
  const [origins, setOrigins] = useState<Record<string, ChatMessageOrigin>>({});
  const composerHandle = useRef<CommandLineHandle>(null);
  /** The draft holds dictated words — the next send is marked as a transcript. */
  const dictatedRef = useRef(false);

  // ---- engine (the single mount) ----------------------------------------------------------
  const [justDone, flashDone] = useTransientFlag(TRANSIENT_MS);
  const [justErrored, flashError] = useTransientFlag(TRANSIENT_MS);
  const voiceRef = useRef<ZibbyVoice | null>(null);
  const openRef = useRef(dockOpen);
  useEffect(() => {
    openRef.current = dockOpen;
  });

  const {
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
  } = useChatDock({
    onTurnComplete: (turn: CompletedTurn) => {
      // A dispatched task (create_task / anything that produced a run) = a finished action.
      if (turn.toolEvents.some((e) => e.name.endsWith("create_task") || e.runRef !== undefined)) {
        flashDone();
      }
      // Auto-speak: read the finished reply aloud — only while the overlay is open and voice is on.
      const voice = voiceRef.current;
      if (openRef.current && voice && !voice.muted && turn.text.trim()) {
        voice.speak(turn.turnId, turn.text);
      }
    },
    onTurnError: () => flashError(),
  });

  const sendMessage = useCallback(
    (
      text: string,
      mentions: TaskTarget[] | undefined,
      attachments: TaskAttachmentSet | undefined,
      origin: ChatMessageOrigin,
    ) => {
      const id = send(text, mentions, attachments);
      if (id) setOrigins((prev) => ({ ...prev, [id]: origin }));
    },
    [send],
  );

  /** `CommandLine.onSubmit` (Enter / send button / a spoken utterance routed through the composer). */
  const sendFromComposer = useCallback(
    (text: string, mentions?: TaskTarget[], attachments?: TaskAttachmentSet) => {
      const origin: ChatMessageOrigin = dictatedRef.current ? "voice" : "typed";
      dictatedRef.current = false;
      sendMessage(text, mentions, attachments, origin);
    },
    [sendMessage],
  );

  // A finished dictation: hands-free sends it straight away; push-to-talk lands in the composer
  // (focused, caret at the end) so the operator can fix it before Enter sends it.
  const onUtterance = useCallback(
    (text: string) => {
      if (voiceRef.current?.mode === "handsfree") {
        sendMessage(text, undefined, undefined, "voice");
        return;
      }
      dictatedRef.current = true;
      setInjectedText((prev) => (prev ? `${prev} ${text}` : text));
    },
    [sendMessage],
  );

  /** `ask` / "Fix it" from the canvas: into the composer, never sent. */
  const onCanvasPrefill = useCallback((text: string) => {
    setInjectedText((prev) => (prev ? `${prev}\n\n${text}` : text));
  }, []);
  // A store prefill (the palette's "Ask Zibby"): taken once into the composer as its draft and
  // cleared — never sent. Waits for the overlay to be up, since the composer unmounts when closed
  // and only applies injected text that arrives after its mount.
  useEffect(() => {
    if (!initialText || phase === "closed") return;
    // A one-shot handoff from the chat store (another component's state), not derived state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInjectedText((prev) => (prev ? `${prev}\n\n${initialText}` : initialText));
    setInitialText(null);
  }, [initialText, phase, setInitialText]);
  /** An approved `propose`: sent as the operator's own typed message. */
  const onCanvasSend = useCallback(
    (text: string) => sendMessage(text, undefined, undefined, "typed"),
    [sendMessage],
  );

  // ---- voice ---------------------------------------------------------------------------
  const voice = useZibbyVoice({ enabled: dockOpen, onUtterance });
  useEffect(() => {
    voiceRef.current = voice;
  });

  useSpaceToTalk({
    enabled: dockOpen && phase === "open",
    onDown: voice.pressTalk,
    onUp: voice.releaseTalk,
  });

  // Full mode hides the chat column, voice dock included: talking brings the chat back beside it.
  useEffect(() => {
    if (voice.listening && canvasMode === "full") setCanvasMode("split");
  }, [voice.listening, canvasMode, setCanvasMode]);

  // ---- summon / dismiss -------------------------------------------------------------------
  useZibbySummon({
    open: dockOpen,
    setOpen: (next) => (next ? open() : setDockOpen(false)),
    phase,
    pressTalk: voice.pressTalk,
    releaseTalk: voice.releaseTalk,
    cancelTalk: voice.cancelTalk,
  });

  // Cards and links in the thread navigate — leave the overlay behind on a route change.
  const lastPathname = useRef(pathname);
  useEffect(() => {
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
    setDockOpen(false);
  }, [pathname, setDockOpen]);

  // Every open puts the caret in the input, so typing can start at once. Runs after the DS
  // overlay's own focus move (child effects first).
  const focusedOnOpen = useRef(false);
  useEffect(() => {
    if (phase === "closed" || phase === "leaving") {
      focusedOnOpen.current = false;
    } else if (!focusedOnOpen.current) {
      focusedOnOpen.current = true;
      composerHandle.current?.focus();
    }
  }, [phase]);

  // Listening hides the composer; when it ends the caret goes back to the text input (the DS
  // overlay's own restore lands on the composer's first focusable — a chip button).
  const wasListening = useRef(false);
  useEffect(() => {
    const was = wasListening.current;
    wasListening.current = voice.listening;
    if (was && !voice.listening && phase === "open") composerHandle.current?.focus();
  }, [voice.listening, phase]);

  // A file dragged over the closed app summons Zibby with the drop zone showing.
  useWindowFileDrag(!dockOpen, () => {
    open();
    setDragging(true);
  });
  const onFilesDrop = useCallback((files: File[]) => {
    setInjectedFiles(files.slice(0, MAX_ATTACHED_FILES));
  }, []);

  // A file / folder dragged out of the folder panel becomes the chat's "about" context: the
  // agent is told the absolute paths (as data) and the context chip shows what is attached.
  const onPathsDrop = useCallback(
    (raw: string) => {
      const dropped = parseDraggedPaths(raw);
      if (dropped.length === 0) return;
      setAbout((current) =>
        pathAbout(current, dropped, (count) => t("folder.panel.count", { count })),
      );
      composerHandle.current?.focus();
    },
    [setAbout, t],
  );

  // Where the orb flies from / back to: the header Zibby section's orb (measured whenever the open flag flips).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const origin = useMemo(() => readOrbOrigin(), [dockOpen]);

  // ---- conversations -----------------------------------------------------------------------
  const conversations = useZibbyConversations({ busy: thinking, active: dockOpen });
  const { createTask, pendingFor } = useZibbyCreateTask();
  // While the overlay is open (desktop), every "new task" entry — the New menu, ⌥N, the CREATE TASK
  // action — renders the same form in the side slot instead of the right-edge sheet behind it.
  const redirectNewTask = useCallback(
    (preset?: NewTaskPreset) => {
      openCompose({ kind: "task", ...(preset && { preset }) });
      return true;
    },
    [openCompose],
  );
  useNewTaskRedirect(dockOpen && !compact ? redirectNewTask : null);

  // While the overlay is open: ⌥ H history, ⌥ N new chat, ⌥ C clear (`event.code` — Option
  // changes `event.key` on macOS), ⌘⇧↵ canvas full/back, ⌘\ close / reopen the last canvas.
  // Also fed by the canvas bridge (`z:key`), so the same keys work with focus inside the iframe.
  const { startNew, clearActive } = conversations;
  const lastCanvas = useRef<OpenCanvas | null>(null);
  const [sessionHidden, setSessionHidden] = useState(false);
  // Read by the key handler (declared below, after the pinned list it needs).
  const pinnedRef = useRef<SessionArtifact[]>([]);
  const openArtifactRef = useRef<(a: SessionArtifact) => void>(() => undefined);
  useEffect(() => {
    if (canvas) lastCanvas.current = canvas;
  });
  const handleHostKey = useCallback(
    (k: HostKey): boolean => {
      // Esc while talking drops the utterance; the overlay stays (it skips a handled Esc).
      const talking = voiceRef.current;
      if (k.key === "Escape" && talking?.listening) {
        talking.cancelTalk();
        return true;
      }
      if (k.ctrlKey) return false;
      if (k.altKey && !k.metaKey && !k.shiftKey) {
        if (k.code === "KeyH") setHistoryOpen((prev) => !prev);
        else if (k.code === "KeyN") startNew();
        else if (k.code === "KeyC") clearActive();
        else return false;
        return true;
      }
      if (compact || k.altKey || !k.metaKey) return false;
      // ⌘. hides / shows the session panel; ⌘1–9 opens pinned item N.
      if (!k.shiftKey && (k.key === "." || k.code === "Period")) {
        setSessionHidden((prev) => !prev);
        return true;
      }
      if (!k.shiftKey && /^Digit[1-9]$/.test(k.code)) {
        const item = pinnedRef.current[Number(k.code.slice(5)) - 1];
        if (!item) return false;
        openArtifactRef.current(item);
        return true;
      }
      if (k.shiftKey && k.key === "Enter" && canvas) {
        setCanvasMode(canvasMode === "full" ? "split" : "full");
        return true;
      }
      if (!k.shiftKey && (k.key === "\\" || k.code === "Backslash")) {
        if (canvas) closeCanvas();
        else if (lastCanvas.current) openCanvas(lastCanvas.current);
        else return false;
        return true;
      }
      return false;
    },
    [
      compact,
      canvas,
      canvasMode,
      startNew,
      clearActive,
      setCanvasMode,
      closeCanvas,
      openCanvas,
      setHistoryOpen,
    ],
  );
  useEffect(() => {
    if (!dockOpen) return;
    // Capture phase + stopImmediatePropagation: while the overlay is open its keys (⌥N = new chat)
    // win over the app-wide ones (⌥N = new task, ⌥1… = navigation).
    const onKeyDown = (event: KeyboardEvent) => {
      if (!handleHostKey(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dockOpen, handleHostKey]);

  /** Esc: full → split, else close the canvas (the overlay's own Esc order, for the iframe). */
  const dismissCanvas = useCallback(
    (mode: "split" | "full") => {
      if (mode === "full") return setCanvasMode("split");
      // One thing occupies the side slot at a time — close whichever it is.
      closeCanvas();
      closeWeb();
      closeBrowser();
      closeDetail();
      closeFile();
      closeFolder();
      closePage();
      closeCompose();
    },
    [
      setCanvasMode,
      closeCanvas,
      closeWeb,
      closeBrowser,
      closeDetail,
      closeFile,
      closeFolder,
      closePage,
      closeCompose,
    ],
  );
  /** `z:key` from the canvas page. ⌥Space is the summon chip's toggle — the overlay is open, so it closes. */
  const onCanvasKey = useCallback(
    (k: CanvasKeyPayload) => {
      if (k.key === "Escape") dismissCanvas(canvasMode);
      else if (k.altKey && !k.metaKey && !k.shiftKey && k.code === "Space") setDockOpen(false);
      else handleHostKey(k);
    },
    [dismissCanvas, canvasMode, handleHostKey, setDockOpen],
  );

  // Canvas panel width share, remembered across sessions.
  const [canvasRatio, setCanvasRatio] = useState(readCanvasRatio);
  const onCanvasRatioChange = useCallback((ratio: number) => {
    setCanvasRatio(ratio);
    try {
      window.localStorage.setItem(CANVAS_RATIO_KEY, String(ratio));
    } catch {
      // Storage unavailable — the ratio still applies for this session.
    }
  }, []);

  // The open canvas follows newer versions of itself in the thread (publish / set_canvas_params).
  const followVersion = canvas ? latestCanvasWidget(messages, canvas.id)?.version : undefined;
  useEffect(() => {
    if (canvas && followVersion !== undefined && followVersion > canvas.version) {
      openCanvas({ ...canvas, version: followVersion });
      setCanvasMode(canvasMode); // openCanvas resets to split; keep full
    }
  }, [canvas, canvasMode, followVersion, openCanvas, setCanvasMode]);

  // Phone: the newest canvas of the thread, pinned as a small thumbnail (tap opens the browser).
  const resolvedTheme = useResolvedTheme();
  const pinWidget = compact ? latestCanvasWidget(messages) : null;
  const pinUrls = pinWidget ? canvasUrls(pinWidget.id, pinWidget.version, resolvedTheme) : null;
  const pinnedCanvas =
    pinWidget && pinUrls?.external ? (
      <CanvasCard
        colorScheme={resolvedTheme}
        href={pinUrls.external}
        size="pin"
        src={pinUrls.frame ?? pinUrls.external}
        title={pinWidget.title}
        version={pinWidget.version}
      />
    ) : undefined;

  // ---- orb ----------------------------------------------------------------------------------
  const online = useOnline();
  const lastMessage = messages.at(-1);
  // Something awaits the operator: the last reply (or the live turn) carries an `approvals` card.
  const needsDecision = (
    stream.streaming
      ? stream.toolEvents
      : lastMessage?.role === "assistant"
        ? (lastMessage.toolEvents ?? [])
        : []
  ).some((e) => e.widget?.kind === "approvals");
  const orbState = deriveOrbState({
    phase,
    listening: voice.listening && (voice.mode === "ptt" || voice.hearing),
    thinking: thinking || voice.transcribing,
    tools: stream.streaming ? stream.toolEvents : [],
    streamingText: stream.streaming && stream.text.length > 0,
    speaking: voice.speaking,
    needsDecision,
    justDone,
    justErrored,
    paused: !online,
    dragging,
  });

  const publish = usePublishZibbyLive();
  useEffect(() => {
    publish({ phase, orbState });
  }, [publish, phase, orbState]);

  const statusText = dragging ? tVoice(DROP_LABEL_KEY) : tVoice(orbStateLabelKey(orbState));
  const tone = orbStateTone(orbState, voice.listening);
  // The presence's elapsed time counts from when the current turn went in flight.
  const [thinkingSince, setThinkingSince] = useState<string | null>(null);
  if (thinking !== (thinkingSince !== null)) {
    setThinkingSince(thinking ? new Date().toISOString() : null);
  }
  const [renaming, setRenaming] = useState(false);
  const locale = useLocale();
  const language = useMemo(() => {
    try {
      return new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
    } catch {
      return locale;
    }
  }, [locale]);
  const hint = voice.hint
    ? tVoice(ZIBBY_VOICE_MESSAGE_KEYS[voice.hint])
    : voice.error
      ? tVoice(ZIBBY_VOICE_MESSAGE_KEYS[voice.error])
      : apiDown
        ? // The open overlay covers the shell, and with it `ApiDownNotice`.
          tApiDown("title")
        : null;

  const desktopWeb = getDesktopWeb();
  // The session's openable artifacts: the session panel's pinned cards (⌘1–9, ↑↓ in a detail).
  const tSession = useTranslations("zibby.session");
  const { data: pendingApprovals } = useApprovalsQuery();
  const pinned = useMemo(
    () =>
      sessionArtifacts(messages)
        .filter((a) => a.kind !== "web" || desktopWeb)
        // Decided approvals drop out; only those still in the pending queue stay.
        .filter((a) => a.kind !== "approval" || pendingApprovals?.some((p) => p.id === a.id)),
    [messages, desktopWeb, pendingApprovals],
  );
  const openArtifact = useCallback(
    (a: SessionArtifact) => {
      switch (a.kind) {
        case "canvas":
          return openCanvas(a.open);
        case "web":
          return openWeb(a.open);
        case "browser":
          return openBrowser();
        case "file":
          return openFile(a.open);
        case "folder":
          return openFolder(a.open);
        case "page":
          return openPage(a.open);
        case "run":
        case "approval":
          return openDetail(chatSelection(a.kind, a.id));
      }
    },
    [openCanvas, openWeb, openBrowser, openFile, openFolder, openPage, openDetail],
  );
  useEffect(() => {
    pinnedRef.current = pinned;
    openArtifactRef.current = openArtifact;
  });
  // Which pinned item the side panel shows (the side chain's priority order).
  const openIndex = pinned.findIndex((a) => {
    switch (a.kind) {
      case "canvas":
        return canvas?.id === a.open.id;
      case "web":
        return !canvas && web?.url === a.open.url;
      case "browser":
        return browser;
      case "file":
        return file?.fileId === a.open.fileId;
      case "folder":
        return folder?.path === a.open.path;
      case "page":
        return page?.path === a.open.path;
      case "run":
      case "approval":
        return detail?.key === chatSelection(a.kind, a.id).key;
    }
  });
  const openPinned = openIndex >= 0 ? pinned[openIndex] : undefined;
  // `/compact` sent from the panel: the last reported fill is stale until the next turn reports
  // (the compact divider only reaches the client with a reloaded transcript).
  const latestUsage = latestContextUsage(messages);
  const [compactedUsage, setCompactedUsage] = useState<typeof latestUsage>(null);
  const usage = latestUsage === compactedUsage ? null : latestUsage;
  const compactCommand = commands.find((c) => c.name === "compact" && c.available);
  // The first browser tool call of a turn opens the live view on its own; closing it mid-turn sticks.
  const browserAutoOpened = useRef(false);
  const browserCallLive = stream.toolEvents.some(isBrowserToolEvent);
  useEffect(() => {
    if (!browserCallLive) browserAutoOpened.current = false;
    else if (!browserAutoOpened.current) {
      browserAutoOpened.current = true;
      if (!compact) openBrowser();
    }
  }, [browserCallLive, compact, openBrowser]);
  // The Claude subagent whose log the thread shows — only while its call is still in the thread
  // (a `/clear` or a reloaded transcript without it falls back to the main thread).
  const openCall = activeSubagent
    ? sessionSubagents(messages, stream.toolEvents).find((c) => c.callId === activeSubagent)
    : undefined;
  const openSubagent = openCall?.callId
    ? {
        label: openCall.label,
        entries: subagentLog(messages, stream.subagentLogs, openCall.callId)?.entries ?? [],
      }
    : null;
  const threadEmpty = messages.length === 0;
  const empty = threadEmpty && !thinking && !stream.streaming;
  const prompt = (text: string) => sendMessage(text, undefined, undefined, "typed");
  const toast = conversations.toast;

  return (
    <ZibbyOverlay
      closeLabel={t("topBar.close")}
      compact={compact}
      composer={
        <ZibbyComposer
          commands={commands}
          compact={compact}
          contextChips={
            dockTarget || about ? (
              <ZibbyContextChips
                about={about}
                onClearAbout={() => setAbout(null)}
                onClearTarget={() => setDockTarget(null)}
                target={dockTarget}
              />
            ) : undefined
          }
          handleRef={composerHandle}
          injectedFiles={injectedFiles}
          injectedText={injectedText}
          level={voice.level}
          listening={voice.listening}
          mode={voice.mode}
          model={model}
          onInjectedFilesConsumed={() => setInjectedFiles(undefined)}
          onInjectedTextConsumed={() => setInjectedText(undefined)}
          onModelChange={setModel}
          onPressTalk={voice.pressTalk}
          onReleaseTalk={voice.releaseTalk}
          onScopeChange={setScope}
          onSend={sendFromComposer}
          onSkillsChange={setSkillIds}
          onStop={stop}
          thinking={thinking}
        />
      }
      dropActive={dragging}
      dropDataType={ZIBBY_PATH_MIME}
      dropHint={t("drop.hint")}
      dropTitle={t("drop.title")}
      empty={empty}
      footer={
        <ZibbyOverlayFooter
          compact={compact}
          mode={voice.mode}
          muted={voice.muted}
          onModeChange={voice.setMode}
          onMutedChange={voice.setMuted}
          onStopSpeaking={() => void voice.interrupt()}
          speaking={voice.speaking}
          voiceUnavailable={!voice.ttsAvailable}
        />
      }
      headerActions={
        <>
          {sessionHidden && !compact ? (
            <ZibbyIconButton
              data-testid={ZibbyHostTestId.SessionShow}
              icon="layout"
              label={tSession("show")}
              onClick={() => setSessionHidden(false)}
            />
          ) : null}
          <ZibbyOverlayHeaderActions
            compact={compact}
            conversations={conversations}
            historyControls={historyId}
            historyOpen={historyOpen}
            onHistoryToggle={() => setHistoryOpen((prev) => !prev)}
            onRename={() => setRenaming(true)}
            threadEmpty={threadEmpty}
          />
        </>
      }
      hint={hint}
      history={<ZibbyHistory conversations={conversations} onClose={() => setHistoryOpen(false)} />}
      historyCollapsed={
        <ZibbyHistory
          collapsed
          conversations={conversations}
          onClose={() => setHistoryOpen(false)}
          onExpand={() => setHistoryOpen(true)}
        />
      }
      historyLabel={t("history.label")}
      historyOpen={historyOpen}
      historyResizeLabel={t("history.resize")}
      historyWidth={historyWidth}
      label={t("label")}
      live={
        !voice.listening && voice.transcript.final ? (
          <span>{voice.transcript.final}</span>
        ) : undefined
      }
      onDataDrop={onPathsDrop}
      onDragActiveChange={setDragging}
      onFilesDrop={onFilesDrop}
      onHistoryWidthChange={setHistoryWidth}
      onOpenChange={setDockOpen}
      onPhaseChange={(next) => {
        setPhase(next);
        if (next === "closed") {
          // Not a user choice: reset to the default without touching the stored preference.
          setHistoryOpenState(!compact && readHistoryOpen());
          setDragging(false);
        }
      }}
      onSideDismiss={dismissCanvas}
      onSideRatioChange={onCanvasRatioChange}
      open={dockOpen}
      orb={(size) => <ZibbyOrb level={voice.level} size={size} state={orbState} />}
      origin={origin}
      pinned={pinnedCanvas}
      presence={
        <ZibbyOverlayPresence
          conversations={conversations}
          onRenamingChange={setRenaming}
          renaming={renaming}
          since={thinkingSince}
          status={<span data-testid={ZibbyHostTestId.Status}>{statusText}</span>}
          tone={tone}
        />
      }
      scrollKey={`${messages.length}:${queued.length}:${stream.text.length}:${thinking}:${activeSubagent}:${openSubagent?.entries.length}`}
      session={
        !compact && !sessionHidden ? (
          <ZibbySession
            activeSubagent={openSubagent ? activeSubagent : null}
            artifacts={pinned}
            compactDisabled={thinking}
            liveToolEvents={stream.toolEvents}
            messages={messages}
            onCompact={
              compactCommand
                ? () => {
                    setCompactedUsage(latestUsage);
                    prompt("/compact");
                  }
                : undefined
            }
            onHide={() => setSessionHidden(true)}
            onOpenArtifact={openArtifact}
            onSelectSubagent={setActiveSubagent}
            usage={usage}
          />
        ) : undefined
      }
      side={
        canvas && !compact ? (
          <ZibbyCanvasPanel
            canvas={canvas}
            key={canvas.id}
            onKey={onCanvasKey}
            onPrefill={onCanvasPrefill}
            onSend={onCanvasSend}
          />
        ) : compose && !compact ? (
          <ZibbyComposePanel
            compose={compose}
            full={canvasMode === "full"}
            key={compose.seq}
            onClose={closeCompose}
            onToggleFull={() => setCanvasMode(canvasMode === "full" ? "split" : "full")}
          />
        ) : detail && !compact ? (
          <ZibbyDetailPanel
            full={canvasMode === "full"}
            onClose={closeDetail}
            onOpen={openDetail}
            onToggleFull={() => setCanvasMode(canvasMode === "full" ? "split" : "full")}
            selection={detail}
          />
        ) : file && !compact ? (
          <ZibbyFilePanel
            file={file}
            full={canvasMode === "full"}
            key={file.fileId}
            onClose={closeFile}
            onShowFolder={
              // The memory file sits in a hidden dir the folder policy refuses — no button there.
              file.path.split("/").some((s) => s.startsWith("."))
                ? undefined
                : () => openFolder({ path: file.path.slice(0, file.path.lastIndexOf("/")) || "/" })
            }
            onToggleFull={() => setCanvasMode(canvasMode === "full" ? "split" : "full")}
          />
        ) : folder && !compact ? (
          <ZibbyFolderPanel
            folder={folder}
            full={canvasMode === "full"}
            key={folder.path}
            onClose={closeFolder}
            onToggleFull={() => setCanvasMode(canvasMode === "full" ? "split" : "full")}
          />
        ) : page && !compact ? (
          <ZibbyPagePanel
            full={canvasMode === "full"}
            onClose={closePage}
            onToggleFull={() => setCanvasMode(canvasMode === "full" ? "split" : "full")}
            page={page}
          />
        ) : browser && !compact ? (
          <ZibbyBrowserPanel
            full={canvasMode === "full"}
            onClose={closeBrowser}
            onToggleFull={() => setCanvasMode(canvasMode === "full" ? "split" : "full")}
          />
        ) : web && !compact && desktopWeb ? (
          <ZibbyWebPanel
            desktop={desktopWeb}
            full={canvasMode === "full"}
            onClose={closeWeb}
            onToggleFull={() => setCanvasMode(canvasMode === "full" ? "split" : "full")}
            page={web}
          />
        ) : undefined
      }
      sideHeader={
        // A compose form has its own header and unsaved input — no breadcrumb back over it.
        compose && !canvas ? undefined : (
          <ZibbySessionBreadcrumb
            backLabel={tSession("back")}
            current={openPinned ? pinnedTitle(openPinned, tSession("kind.browser")) : undefined}
            nextLabel={tSession("next")}
            onBack={() => dismissCanvas("split")}
            onNext={
              openIndex >= 0 && openIndex < pinned.length - 1
                ? () => openArtifact(pinned[openIndex + 1]!)
                : undefined
            }
            onPrev={openIndex > 0 ? () => openArtifact(pinned[openIndex - 1]!) : undefined}
            position={openIndex >= 0 ? { index: openIndex + 1, total: pinned.length } : undefined}
            prevLabel={tSession("prev")}
            trail={openPinned ? [tSession("pinnedSection")] : []}
          />
        )
      }
      sideMode={canvasMode}
      sideRatio={canvasRatio}
      suggestions={
        empty ? (
          <ZibbySuggestions
            items={[
              { label: t("suggestions.today"), onSelect: () => prompt(t("suggestions.today")) },
              {
                label: t("suggestions.approvals"),
                onSelect: () => prompt(t("suggestions.approvals")),
              },
              { label: t("suggestions.prs"), onSelect: () => prompt(t("suggestions.prs")) },
            ]}
            label={t("suggestions.label")}
            lead={t("suggestions.lead")}
          />
        ) : undefined
      }
      thread={
        <ZibbyThread
          creatingTaskFor={pendingFor}
          interruptedId={voice.interruptedId}
          liveText={stream.text}
          liveToolEvents={stream.toolEvents}
          messages={messages}
          onCreateTask={createTask}
          onLeaveSubagent={() => setActiveSubagent(null)}
          onPrompt={prompt}
          onRemoveQueued={removeQueued}
          onResumeQueue={resumeQueue}
          origins={origins}
          queueHeld={queueHeld}
          queued={queued}
          streaming={stream.streaming}
          subagent={openSubagent}
          thinking={thinking}
        />
      }
      toast={
        toast ? (
          <ZibbyToast
            actionLabel={toast.undo ? tConversations("toast.undo") : undefined}
            message={toast.message}
            onAction={toast.undo}
          />
        ) : undefined
      }
      tone={tone}
      voiceDock={
        voice.listening ? (
          <ZibbyVoiceDock
            final={voice.transcript.final}
            hints={
              // Holding Space on a desktop: release sends, Esc cancels. Otherwise (hands-free,
              // phone) the composer's button is hidden, so the dock carries the controls.
              voice.mode === "ptt" && !compact ? (
                <>
                  <span>{t.rich("voiceDock.releaseToSend", { kbd: (c) => <Kbd>{c}</Kbd> })}</span>
                  <span>{t.rich("voiceDock.cancel", { kbd: (c) => <Kbd>{c}</Kbd> })}</span>
                </>
              ) : (
                <>
                  <Button
                    data-testid={ZibbyHostTestId.VoiceSend}
                    intent="secondary"
                    onClick={voice.stopTalk}
                    size="sm"
                  >
                    {t("voiceDock.send")}
                  </Button>
                  <Button
                    data-testid={ZibbyHostTestId.VoiceCancel}
                    intent="ghost"
                    onClick={voice.cancelTalk}
                    size="sm"
                  >
                    {t("voiceDock.discard")}
                  </Button>
                </>
              )
            }
            interim={voice.transcript.interim}
            level={voice.level}
            status={t("voiceDock.listening", { language })}
          />
        ) : undefined
      }
    />
  );
}
