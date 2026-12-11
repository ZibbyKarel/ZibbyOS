"use client";

import {
  type ChatAbout,
  type ChatMessage as ChatMessageType,
  type ChatModel,
  ChatModelSchema,
  DEFAULT_CHAT_MODEL,
  type TaskTarget,
} from "@zibby/contracts";
import {
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { BridgeSelection } from "../bridge/widgets/registry";
import type { NewTaskPreset } from "../tasks";

/** localStorage key the conversation id survives a full page reload under. */
const CHAT_CONVERSATION_KEY = "zibby.chat.conversationId";

/** SSR-guarded read — `null` covers "no window yet", "never set" and storage
 *  that throws (private window, blocked site data). */
function readStoredConversationId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(CHAT_CONVERSATION_KEY);
  } catch {
    return null;
  }
}

/** localStorage key the operator's model pick survives a reload under. */
const CHAT_MODEL_KEY = "zibby.chat.model";

/** Stored pick if valid, else the default — storage that throws also lands on the default. */
function readStoredModel(): ChatModel {
  if (typeof window === "undefined") return DEFAULT_CHAT_MODEL;
  try {
    const parsed = ChatModelSchema.safeParse(window.localStorage.getItem(CHAT_MODEL_KEY));
    return parsed.success ? parsed.data : DEFAULT_CHAT_MODEL;
  } catch {
    return DEFAULT_CHAT_MODEL;
  }
}

export interface ChatStore {
  /**
   * Open the shell-global Zibby overlay (ZB-12), minting a conversation if this thread
   * doesn't have one yet. `target` scopes the dock to an **explicit** destination
   * (O-20: a department page opens it pre-scoped to that department — "explicit
   * target overrides the classifier"); omitting it keeps whatever scope is set.
   */
  open: (target?: TaskTarget) => void;
  /** Whether the Zibby overlay is open (summoned). */
  dockOpen: boolean;
  setDockOpen: (open: boolean) => void;
  /**
   * Text to prefill the composer with on its next mount/open (e.g. the palette's "Ask Zibby").
   * The overlay takes it once as the draft and clears it — it is never sent on its own.
   */
  initialText: string | null;
  setInitialText: (text: string | null) => void;
  /**
   * The dock's explicit routing scope. `null` = automatic (the classifier routes).
   * A per-turn `@`-mention in the composer still wins over this for that turn.
   */
  dockTarget: TaskTarget | null;
  setDockTarget: Dispatch<SetStateAction<TaskTarget | null>>;
  /**
   * The conversation this thread owns. Minted once (lazily, the first time it's
   * needed) and then PRESERVED across navigation, so the operator can dip in and
   * out without losing the thread — the same id keeps `--resume`-ing ZIBBY's
   * `claude` session. Only `newChat` mints a fresh id.
   */
  conversationId: string | null;
  /** Mint a conversation id if this thread doesn't have one yet (idempotent). */
  ensureConversation: () => void;
  /**
   * Adopt a conversation id without minting one — used by the dock's mount
   * hydration to accept the server's authoritative id (the cold-start case where
   * localStorage is empty but the server already has an active thread).
   */
  setConversationId: Dispatch<SetStateAction<string | null>>;
  /** The transcript, lifted here so it survives the dock collapsing. */
  messages: ChatMessageType[];
  setMessages: Dispatch<SetStateAction<ChatMessageType[]>>;
  /** Start a fresh thread: clears the transcript, `about`, and mints a new conversation id (returned). */
  newChat: () => string;
  /**
   * What the thread is about (todo-29) — sticky like `dockTarget`: sent with every
   * turn until the operator clears the chip or starts a new chat.
   */
  about: ChatAbout | null;
  setAbout: Dispatch<SetStateAction<ChatAbout | null>>;
  /**
   * Open the dock about `next`. The same item (kind + id) keeps the thread and
   * only refreshes its details; a different item starts a fresh conversation.
   */
  openAbout: (next: ChatAbout) => void;
  /** The model the next turn runs on (todo-30) — sticky, survives `newChat` and reloads. */
  model: ChatModel;
  setModel: (model: ChatModel) => void;
  /** The canvas open beside the chat (null = none). Closes when the conversation changes. */
  canvas: OpenCanvas | null;
  canvasMode: CanvasMode;
  openCanvas: (canvas: OpenCanvas) => void;
  closeCanvas: () => void;
  /** The web page open beside the chat (desktop only; shares the side slot with the canvas). */
  web: OpenWeb | null;
  openWeb: (web: OpenWeb) => void;
  closeWeb: () => void;
  /** The live view of the headless browser Zibby drives, beside the chat; shares the side slot too. */
  browser: boolean;
  openBrowser: () => void;
  closeBrowser: () => void;
  /** A local file open beside the chat; shares the side slot too. */
  file: OpenFile | null;
  openFile: (file: OpenFile) => void;
  closeFile: () => void;
  /** A local folder browsed beside the chat (todo-28); shares the side slot too. */
  folder: OpenFolder | null;
  openFolder: (folder: OpenFolder) => void;
  closeFolder: () => void;
  /** An internal ZibbyOS page open beside the chat; shares the side slot too. */
  page: OpenPage | null;
  openPage: (page: OpenPage) => void;
  closePage: () => void;
  /** A Bridge sheet (run / approval / PR / …) open beside the chat; shares the side slot too. */
  detail: BridgeSelection | null;
  openDetail: (selection: BridgeSelection) => void;
  closeDetail: () => void;
  /** The new-task form / note editor open beside the chat; shares the side slot too. */
  compose: OpenCompose | null;
  openCompose: (compose: OpenCompose) => void;
  closeCompose: () => void;
  setCanvasMode: (mode: CanvasMode) => void;
}

/** What the side slot's compose panel shows: the canonical new-task form (preset-driven) a new note or a new goal. */
export type OpenCompose = (
  | { kind: "task"; preset?: NewTaskPreset }
  | { kind: "note" }
  | { kind: "goal" }
) & {
  /** Bumped per open so re-opening with a new preset remounts (re-seeds) the form. Set by `openCompose`. */
  seq?: number;
};

export interface OpenCanvas {
  id: string;
  version: number;
  title: string;
}
export interface OpenWeb {
  url: string;
  title?: string;
}
export interface OpenFile {
  fileId: string;
  path: string;
  title?: string;
}
export interface OpenFolder {
  path: string;
  title?: string;
}
export interface OpenPage {
  path: string;
  title?: string;
}
export type CanvasMode = "split" | "full";

const ChatContext = createContext<ChatStore | null>(null);

/**
 * Owns the chat conversation state and the open/scope state of the Zibby overlay
 * (`dockOpen` is its open flag — the name predates the overlay and is kept so existing
 * callers keep working). Mounted once in {@link AppShell}; the overlay itself
 * (`ZibbyHost`) renders on every route and owns the summon shortcut
 * (`useZibbyHotkey`, default ⌥ Space) — the old ⌘/Ctrl+J chord is gone (D-7).
 */
export function ChatProvider({ children }: { children: ReactNode }) {
  // Lazily initialised from localStorage so a full page reload re-attaches to the
  // same thread (rather than minting a new one and orphaning the on-disk
  // transcript + `--resume` session). Only `newChat` mints a fresh id thereafter.
  const [conversationId, setConversationId] = useState<string | null>(readStoredConversationId);
  const [messages, setMessages] = useState<ChatMessageType[]>([]);
  const [dockOpen, setDockOpen] = useState(false);
  const [initialText, setInitialText] = useState<string | null>(null);
  const [dockTarget, setDockTarget] = useState<TaskTarget | null>(null);
  const [model, setModelState] = useState<ChatModel>(DEFAULT_CHAT_MODEL);
  // A canvas belongs to the conversation it was opened in — switching conversations hides it.
  const [openedCanvas, setOpenedCanvas] = useState<{
    canvas: OpenCanvas;
    conversationId: string | null;
  } | null>(null);
  const [canvasMode, setCanvasMode] = useState<CanvasMode>("split");
  const canvas = openedCanvas?.conversationId === conversationId ? openedCanvas.canvas : null;
  const [openedWeb, setOpenedWeb] = useState<{
    web: OpenWeb;
    conversationId: string | null;
  } | null>(null);
  const web = openedWeb?.conversationId === conversationId ? openedWeb.web : null;
  const [browserConversation, setBrowserConversation] = useState<{ id: string | null } | null>(
    null,
  );
  const browser = browserConversation?.id === conversationId;
  const [openedDetail, setOpenedDetail] = useState<{
    selection: BridgeSelection;
    conversationId: string | null;
  } | null>(null);
  const detail = openedDetail?.conversationId === conversationId ? openedDetail.selection : null;
  const [openedFile, setOpenedFile] = useState<{
    file: OpenFile;
    conversationId: string | null;
  } | null>(null);
  const file = openedFile?.conversationId === conversationId ? openedFile.file : null;
  const [openedFolder, setOpenedFolder] = useState<{
    folder: OpenFolder;
    conversationId: string | null;
  } | null>(null);
  const folder = openedFolder?.conversationId === conversationId ? openedFolder.folder : null;
  const [openedPage, setOpenedPage] = useState<{
    page: OpenPage;
    conversationId: string | null;
  } | null>(null);
  const page = openedPage?.conversationId === conversationId ? openedPage.page : null;
  const [openedCompose, setOpenedCompose] = useState<{
    compose: OpenCompose;
    conversationId: string | null;
  } | null>(null);
  const composeSeq = useRef(0);
  const compose = openedCompose?.conversationId === conversationId ? openedCompose.compose : null;
  // Canvas, web, file, folder, page, detail and compose share the one side slot: opening one replaces the others.
  const clearSide = useCallback(() => {
    setOpenedCanvas(null);
    setOpenedWeb(null);
    setBrowserConversation(null);
    setOpenedFile(null);
    setOpenedFolder(null);
    setOpenedPage(null);
    setOpenedDetail(null);
    setOpenedCompose(null);
  }, []);
  const openCanvas = useCallback(
    (next: OpenCanvas) => {
      clearSide();
      setOpenedCanvas({ canvas: next, conversationId });
      setCanvasMode("split");
    },
    [conversationId, clearSide],
  );
  const closeCanvas = useCallback(() => setOpenedCanvas(null), []);
  const openWeb = useCallback(
    (next: OpenWeb) => {
      clearSide();
      setOpenedWeb({ web: next, conversationId });
      setCanvasMode("split");
    },
    [conversationId, clearSide],
  );
  const closeWeb = useCallback(() => setOpenedWeb(null), []);
  const openBrowser = useCallback(() => {
    clearSide();
    setBrowserConversation({ id: conversationId });
    setCanvasMode("split");
  }, [conversationId, clearSide]);
  const closeBrowser = useCallback(() => setBrowserConversation(null), []);
  const openFile = useCallback(
    (next: OpenFile) => {
      clearSide();
      setOpenedFile({ file: next, conversationId });
      setCanvasMode("split");
    },
    [conversationId, clearSide],
  );
  const closeFile = useCallback(() => setOpenedFile(null), []);
  const openFolder = useCallback(
    (next: OpenFolder) => {
      clearSide();
      setOpenedFolder({ folder: next, conversationId });
      setCanvasMode("split");
    },
    [conversationId, clearSide],
  );
  const closeFolder = useCallback(() => setOpenedFolder(null), []);
  const openPage = useCallback(
    (next: OpenPage) => {
      clearSide();
      setOpenedPage({ page: next, conversationId });
      setCanvasMode("split");
    },
    [conversationId, clearSide],
  );
  const closePage = useCallback(() => setOpenedPage(null), []);
  const openDetail = useCallback(
    (selection: BridgeSelection) => {
      clearSide();
      // An in-sheet jump keeps the panel's full / split mode; a fresh open starts split.
      if (!detail) setCanvasMode("split");
      setOpenedDetail({ selection, conversationId });
    },
    [conversationId, detail, clearSide],
  );
  const closeDetail = useCallback(() => setOpenedDetail(null), []);
  const openCompose = useCallback(
    (next: OpenCompose) => {
      clearSide();
      setOpenedCompose({ compose: { ...next, seq: ++composeSeq.current }, conversationId });
      setCanvasMode("split");
    },
    [conversationId, clearSide],
  );
  const closeCompose = useCallback(() => setOpenedCompose(null), []);
  const [about, setAboutState] = useState<ChatAbout | null>(null);
  // Mirror of `about` that is current synchronously, so `openAbout` can stay
  // identity-stable and never read a stale closure between two calls.
  const aboutRef = useRef<ChatAbout | null>(null);
  const setAbout = useCallback<Dispatch<SetStateAction<ChatAbout | null>>>((value) => {
    const next = typeof value === "function" ? value(aboutRef.current) : value;
    aboutRef.current = next;
    setAboutState(next);
  }, []);

  // Keep localStorage in sync so the NEXT full reload finds this id — cleared
  // entirely when there's no conversation (nothing to resume).
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (conversationId) {
        window.localStorage.setItem(CHAT_CONVERSATION_KEY, conversationId);
      } else {
        window.localStorage.removeItem(CHAT_CONVERSATION_KEY);
      }
    } catch {
      // Storage unavailable — the thread still works, it just won't survive a reload.
    }
  }, [conversationId]);

  // Read storage after mount (not in the initialiser) so the server render and
  // the first client render agree; the pick is written only by `setModel`, so
  // mount never clobbers a stored (even invalid) value.
  useEffect(() => {
    // Deliberate post-mount hydration from storage (SSR-safe).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setModelState(readStoredModel());
  }, []);
  const setModel = useCallback((next: ChatModel) => {
    setModelState(next);
    try {
      window.localStorage.setItem(CHAT_MODEL_KEY, next);
    } catch {
      // Storage unavailable — the pick still applies, it just won't survive a reload.
    }
  }, []);

  const ensureConversation = useCallback(() => {
    setConversationId((id) => id ?? `conv_${crypto.randomUUID()}`);
  }, []);

  const open = useCallback(
    (target?: TaskTarget) => {
      ensureConversation();
      if (target) setDockTarget(target);
      setDockOpen(true);
    },
    [ensureConversation],
  );

  // "New chat" — drop the transcript and mint a fresh id so the next turn starts a
  // clean `claude` session (no `--resume`).
  const newChat = useCallback(() => {
    setMessages([]);
    setAbout(null);
    const id = `conv_${crypto.randomUUID()}`;
    setConversationId(id);
    return id;
  }, [setAbout]);

  const openAbout = useCallback(
    (next: ChatAbout) => {
      const current = aboutRef.current;
      if (!(current?.kind === next.kind && current.id === next.id)) newChat();
      setAbout(next);
      setDockOpen(true);
    },
    [newChat, setAbout],
  );

  const value = useMemo<ChatStore>(
    () => ({
      open,
      dockOpen,
      setDockOpen,
      initialText,
      setInitialText,
      dockTarget,
      setDockTarget,
      conversationId,
      ensureConversation,
      setConversationId,
      messages,
      setMessages,
      newChat,
      about,
      setAbout,
      openAbout,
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
    }),
    [
      open,
      dockOpen,
      initialText,
      dockTarget,
      conversationId,
      ensureConversation,
      messages,
      newChat,
      about,
      setAbout,
      openAbout,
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
    ],
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatStore {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChat must be used within ChatProvider");
  return ctx;
}

/** Like {@link useChat} but `null` outside a provider — for drop-in affordances. */
export function useOptionalChat(): ChatStore | null {
  return useContext(ChatContext);
}
