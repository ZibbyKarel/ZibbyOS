import type { ChatAbout, ChatCommand, ChatMessage, TaskTarget } from "@zibby/contracts";
import {
  CanvasPanelTestId,
  DropdownTestId,
  StatusDotTestId,
  ZibbyBubbleTestId,
  ZibbyComposerBarTestId,
  ZibbyContextChipTestId,
  ZibbyHistoryPanelTestId,
  ZibbyOverlayTestId,
  ZibbyPanelHeaderTestId,
  ZibbyPresenceTestId,
  ZibbySessionPanelTestId,
  ZibbyToastTestId,
  ZibbyTopBarMenuTestId,
  ZibbyVoiceDockTestId,
} from "@zibby/design-system";
import userEvent from "@testing-library/user-event";
import { type Ref, useEffect } from "react";
import { act, fireEvent, renderWithProviders, screen, waitFor, within } from "../../test/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatProvider, useChat } from "../chat/ChatContext";
import { ChatMessageTestId } from "../chat/components/ChatMessageParts";
import { ChatTranscriptTestId } from "../chat/components/ChatTranscript";
import type { ChatDockEngine, ChatDockOptions } from "../chat/hooks/useChatDock";
import type { ChatStreamState } from "../chat/hooks/useChatStream";
import type { CommandLineHandle } from "../tasks/components/CommandLine/CommandLine";
import { ZibbyContextChipsTestId } from "./composer/ZibbyContextChips";
import { ZibbyComposerTestId } from "./composer/ZibbyComposer";
import type { ZibbyConversations } from "./conversations";
import { ZibbyOverlayFooterTestId } from "./footer/ZibbyOverlayFooter";
import { ZibbyLiveProvider, useZibbyLive } from "./live/ZibbyLiveContext";
import { ZIBBY_PATH_MIME } from "./folderDrag";
import { ZibbyFilePanelTestId } from "./ZibbyFilePanel";
import { ZibbyHost, ZibbyHostTestId } from "./ZibbyHost";
import { ZibbyPagePanelTestId } from "./ZibbyPagePanel";
import { ZibbyThreadTestId } from "./thread/ZibbyThread";
import { ZibbyOverlayHeaderTestId } from "./topbar/ZibbyOverlayHeader";
import type { ZibbyVoice } from "./voice/useZibbyVoice";

// ---- environment -------------------------------------------------------------------------
let mockPath = "/dashboard";
const routerPush = vi.fn();
const openNewTask = vi.fn();
vi.mock("../tasks", () => ({
  useNewTask: () => ({ open: openNewTask }),
  useNewTaskRedirect: () => undefined,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush, replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => mockPath,
  useSearchParams: () => new URLSearchParams(),
}));

let apiUnreachable = false;
vi.mock("../runs/runEvents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runs/runEvents")>()),
  useApiUnreachable: () => apiUnreachable,
}));

// Reduced motion → the overlay opens/closes without animation delays.
beforeEach(() => {
  apiUnreachable = false;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
    onchange: null,
  })) as typeof window.matchMedia;
});

// ---- engine / voice / conversations mocks ----------------------------------------------------
const EMPTY_STREAM: ChatStreamState = {
  turnId: null,
  text: "",
  toolEvents: [],
  subagentLogs: [],
  streaming: false,
  error: null,
};

let engine: ChatDockEngine;
let engineOptions: ChatDockOptions | undefined;
vi.mock("../chat/hooks/useChatDock", () => ({
  useChatDock: (options?: ChatDockOptions) => {
    engineOptions = options;
    return engine;
  },
}));

let voice: ZibbyVoice;
let voiceOptions: { enabled: boolean; onUtterance: (text: string) => void } | undefined;
vi.mock("./voice/useZibbyVoice", () => ({
  useZibbyVoice: (options: { enabled: boolean; onUtterance: (text: string) => void }) => {
    voiceOptions = options;
    return voice;
  },
}));

let conversations: ZibbyConversations;
const useConversationsOptions: { busy?: boolean; active?: boolean }[] = [];
vi.mock("./conversations", () => ({
  useZibbyConversations: (options: { busy?: boolean; active?: boolean }) => {
    useConversationsOptions.push(options);
    return conversations;
  },
}));

const handoffMutate = vi.fn();
vi.mock("../chat/mutations", () => ({
  useCreateChatHandoffMutation: () => ({
    mutate: handoffMutate,
    isPending: false,
    variables: undefined,
  }),
}));
vi.mock("../chat/mutations/useSynthesizeSpeechMutation", () => ({
  useSynthesizeSpeechMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../chat/hooks/useAudioPlayback", () => ({
  useAudioPlayback: () => ({ isPlaying: false, play: vi.fn(), stop: vi.fn() }),
}));
const approvalsState = vi.hoisted(() => ({ pending: [] as { id: string }[] }));
vi.mock("../approvals", () => ({
  useApprovalsQuery: () => ({ data: approvalsState.pending }),
  // The pinned approval card (narrow ChatApprovalWidgetCard) reads its approval live.
  useApprovalQuery: (id: string) => ({
    data: { id, status: "pending", summary: `summary ${id}`, detail: "" },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useApproveMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useRejectMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../system", () => ({ useSystemConfigQuery: () => ({ data: undefined }) }));
vi.mock("../ai-providers", () => ({ useTierLabel: () => (tier: string) => `tier:${tier}` }));
// The compose forms (task / goal / note) have their own suites; here only its presence matters.
vi.mock("./ZibbyComposePanel", () => ({
  ZibbyComposePanel: () => <div data-testid="compose-panel-stub" />,
}));
vi.mock("./widgets/ChatWidgetCard", () => ({
  ChatWidgetCard: (p: { widget: { kind: string }; onPrompt?: (text: string) => void }) => (
    <button data-testid="widget-card" onClick={() => p.onPrompt?.("fix it")} type="button">
      {p.widget.kind}
    </button>
  ),
}));

// The rich composer is covered by its own suite; here a stub records the props the host wires.
interface ComposerStubProps {
  onSubmit: (
    text: string,
    target?: TaskTarget,
    attachments?: { attachmentSetId?: string; files: { name: string; size: number }[] },
    mentions?: TaskTarget[],
  ) => void;
  handleRef?: Ref<CommandLineHandle>;
  injectedText?: string;
  injectedFiles?: File[];
  onInjectedFilesConsumed?: () => void;
  onInjectedTextConsumed?: () => void;
  onScopeChange?: (kind: string, id: string | undefined) => void;
  onSkillsChange?: (ids: string[]) => void;
  leadingActions?: React.ReactNode;
  bottomStart?: React.ReactNode;
  bottomEnd?: React.ReactNode;
  submitDisabled?: boolean;
  slashCommands?: ChatCommand[];
  placeholder?: string;
  multipleTargets?: boolean;
  allowSkillMentions?: boolean;
  showAttach?: boolean;
  scopeKinds?: readonly string[];
  maxRows?: number;
}
let composerProps: ComposerStubProps | undefined;
const focusInput = vi.fn();
vi.mock("../tasks/components/CommandLine/CommandLine", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    CommandLine: (props: ComposerStubProps) => {
      composerProps = props;
      useImperativeHandle(props.handleRef, () => ({
        submitSpoken: () => false,
        focus: focusInput,
      }));
      return (
        <div data-testid="command-line-stub">
          <span data-testid="stub-injected-text">{props.injectedText}</span>
          <span data-testid="stub-injected-files">
            {props.injectedFiles?.map((f) => f.name).join(",")}
          </span>
          {props.bottomStart}
          {props.leadingActions}
          {props.bottomEnd}
        </div>
      );
    },
  };
});

// ---- fixtures ------------------------------------------------------------------------------
function makeEngine(overrides: Partial<ChatDockEngine> = {}): ChatDockEngine {
  return {
    stream: EMPTY_STREAM,
    thinking: false,
    commands: [],
    queued: [],
    queueHeld: false,
    stop: vi.fn(),
    removeQueued: vi.fn(),
    resumeQueue: vi.fn(),
    send: vi.fn(() => "u-sent"),
    setScope: vi.fn(),
    setSkillIds: vi.fn(),
    activeSubagent: null,
    setActiveSubagent: vi.fn(),
    ...overrides,
  };
}

function makeVoice(overrides: Partial<ZibbyVoice> = {}): ZibbyVoice {
  return {
    supported: true,
    mode: "ptt",
    setMode: vi.fn(),
    listening: false,
    hearing: false,
    transcript: { final: "", interim: "" },
    transcribing: false,
    level: 0,
    hint: null,
    startTalk: vi.fn(),
    stopTalk: vi.fn(),
    cancelTalk: vi.fn(),
    pressTalk: vi.fn(),
    releaseTalk: vi.fn(),
    muted: false,
    setMuted: vi.fn(),
    speaking: false,
    speakingId: null,
    speakLevel: 0,
    interruptedId: null,
    speak: vi.fn(),
    interrupt: vi.fn(() => null),
    ttsAvailable: true,
    error: null,
    ...overrides,
  };
}

function makeConversations(overrides: Partial<ZibbyConversations> = {}): ZibbyConversations {
  return {
    activeId: "conv-1",
    activeTitle: "Nový chat",
    count: 2,
    query: "",
    setQuery: vi.fn(),
    groups: [
      {
        label: "Dnes",
        items: [
          { id: "conv-1", title: "Nový chat", time: "teď", active: true },
          { id: "conv-2", title: "Rebase #47385", time: "09:12", active: false },
        ],
      },
    ],
    loading: false,
    busy: false,
    open: vi.fn(),
    startNew: vi.fn(),
    stop: vi.fn(),
    rename: vi.fn(),
    clearActive: vi.fn(),
    remove: vi.fn(),
    toast: null,
    dismissToast: vi.fn(),
    ...overrides,
  };
}

const msg = (
  over: Partial<ChatMessage> & Pick<ChatMessage, "id" | "role" | "text">,
): ChatMessage => ({
  at: "2026-11-15T17:34:00.000Z",
  ...over,
});

let chat: ReturnType<typeof useChat>;
let live: ReturnType<typeof useZibbyLive>;
function Probe() {
  const chatNow = useChat();
  const liveNow = useZibbyLive();
  useEffect(() => {
    chat = chatNow;
    live = liveNow;
  });
  return null;
}

function renderHost() {
  return renderWithProviders(
    <ChatProvider>
      <ZibbyLiveProvider>
        <Probe />
        <ZibbyHost />
      </ZibbyLiveProvider>
    </ChatProvider>,
  );
}

async function openOverlay() {
  act(() => chat.open());
  await screen.findByTestId(ZibbyOverlayTestId.Root);
  await waitFor(() => expect(live.phase).toBe("open"));
}

const status = () => screen.getByTestId(ZibbyHostTestId.Status).textContent;
/** The status line's dot (in the presence line next to the status text). */
const statusDot = () =>
  within(screen.getByTestId(ZibbyPresenceTestId.Line)).getByTestId(StatusDotTestId.Dot);

beforeEach(() => {
  mockPath = "/dashboard";
  routerPush.mockClear();
  openNewTask.mockClear();
  handoffMutate.mockReset();
  focusInput.mockReset();
  composerProps = undefined;
  engine = makeEngine();
  voice = makeVoice();
  conversations = makeConversations();
  window.localStorage.clear();
  useConversationsOptions.length = 0;
  approvalsState.pending = [];
});

// ---- tests ------------------------------------------------------------------------------------
describe("ZibbyHost — open / close", () => {
  it("renders nothing until summoned, then the dialog, with the voice engine switched on", async () => {
    renderHost();
    expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).not.toBeInTheDocument();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.Root)).toHaveAccessibleName("Zibby");
    expect(voiceOptions?.enabled).toBe(true);
  });

  it("open() from any caller (a department page) with a target scopes the thread", async () => {
    renderHost();
    act(() => chat.open({ kind: "department", id: "dev", name: "Dev" }));
    await screen.findByTestId(ZibbyOverlayTestId.Root);
    expect(screen.getByTestId(ZibbyContextChipsTestId.TargetChip)).toHaveTextContent("Dev");
  });

  it("closes on Esc (history first) and on the close button", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    await user.click(screen.getByTestId(ZibbyOverlayTestId.Close));
    await waitFor(() =>
      expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).not.toBeInTheDocument(),
    );
    expect(chat.dockOpen).toBe(false);

    await openOverlay();
    // History is a persistent panel: one Esc closes the whole overlay and leaves the preference alone.
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).not.toBeInTheDocument(),
    );
    expect(window.localStorage.getItem("zibby.history.open")).toBeNull();
  });

  it("closes when the route changes (cards and links in the thread navigate)", async () => {
    const view = renderHost();
    await openOverlay();
    mockPath = "/runs";
    view.rerender(
      <ChatProvider>
        <ZibbyLiveProvider>
          <Probe />
          <ZibbyHost />
        </ZibbyLiveProvider>
      </ChatProvider>,
    );
    await waitFor(() => expect(chat.dockOpen).toBe(false));
  });

  it("the summon hotkey: a tap opens, a second tap closes", async () => {
    renderHost();
    const tap = () => {
      fireEvent.keyDown(window, { code: "Space", key: " ", altKey: true });
      fireEvent.keyUp(window, { code: "Space", key: " ", altKey: true });
    };
    tap();
    await screen.findByTestId(ZibbyOverlayTestId.Root);
    await waitFor(() => expect(live.phase).toBe("open"));
    tap();
    await waitFor(() => expect(chat.dockOpen).toBe(false));
    expect(voice.cancelTalk).toHaveBeenCalled();
  });

  it("the old ⌘/Ctrl+J chord does nothing", () => {
    renderHost();
    fireEvent.keyDown(window, { key: "j", ctrlKey: true });
    expect(chat.dockOpen).toBe(false);
  });

  it("canvas: ⌘⇧↵ toggles full, ⌘\\ closes and reopens the last canvas", async () => {
    vi.stubEnv("NEXT_PUBLIC_CANVAS_URL", "http://localhost:3334");
    renderHost();
    await openOverlay();
    const c = { id: "abc1234567", version: 1, title: "Plan" };
    act(() => chat.openCanvas(c));
    expect(await screen.findByTestId(CanvasPanelTestId.Root)).toBeInTheDocument();
    expect(screen.getByTestId(CanvasPanelTestId.Frame)).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-pointer-lock allow-modals allow-same-origin",
    );
    fireEvent.keyDown(window, { key: "Enter", code: "Enter", metaKey: true, shiftKey: true });
    await waitFor(() => expect(chat.canvasMode).toBe("full"));
    fireEvent.keyDown(window, { key: "\\", code: "Backslash", metaKey: true });
    await waitFor(() => expect(chat.canvas).toBeNull());
    fireEvent.keyDown(window, { key: "\\", code: "Backslash", metaKey: true });
    await waitFor(() => expect(chat.canvas).toEqual(c));
    vi.unstubAllEnvs();
  });

  it("an open file sits in the side slot; its close button closes it", async () => {
    renderHost();
    await openOverlay();
    act(() => chat.openFile({ fileId: "f1", path: "/tmp/shot.png" }));
    expect(await screen.findByTestId(ZibbyFilePanelTestId.Root)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Close));
    await waitFor(() => expect(chat.file).toBeNull());
  });

  it("pins the session's artifacts in the session panel; a card re-opens the panel in its place", async () => {
    renderHost();
    await openOverlay();
    act(() => {
      chat.ensureConversation();
      chat.setMessages([
        msg({
          id: "a1",
          role: "assistant",
          text: "hotovo",
          toolEvents: [
            {
              name: "show_file",
              status: "ok",
              widget: { kind: "file", fileId: "0123456789abcdef", path: "/tmp/shot.png" },
            },
          ],
        }),
      ]);
    });
    const pinned = await screen.findByTestId(`${ZibbySessionPanelTestId.Section}-pinned`);
    expect(within(pinned).getByTestId("chat-widget-title")).toHaveTextContent("shot.png");
    fireEvent.click(within(pinned).getByTestId("chat-widget-open"));
    await waitFor(() => expect(chat.file?.fileId).toBe("0123456789abcdef"));
    // The detail opens in place of the session panel, with a breadcrumb back.
    expect(screen.queryByTestId(ZibbyOverlayTestId.Session)).toBeNull();
    expect(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbPosition)).toHaveTextContent(
      "1 / 1",
    );
    fireEvent.click(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbBack));
    await waitFor(() => expect(chat.file).toBeNull());
    expect(await screen.findByTestId(ZibbyOverlayTestId.Session)).toBeInTheDocument();
  });

  it("renders the session panel on desktop even for an empty session; ⌘. hides and shows it", async () => {
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbySessionPanelTestId.Root)).toBeInTheDocument();
    // Nothing pinned, no subagents: no sections.
    expect(screen.queryByTestId(`${ZibbySessionPanelTestId.Section}-pinned`)).toBeNull();
    expect(screen.queryByTestId(`${ZibbySessionPanelTestId.Section}-agents`)).toBeNull();
    fireEvent.keyDown(window, { key: ".", code: "Period", metaKey: true });
    await waitFor(() => expect(screen.queryByTestId(ZibbyOverlayTestId.Session)).toBeNull());
    fireEvent.click(screen.getByTestId(ZibbyHostTestId.SessionShow));
    expect(await screen.findByTestId(ZibbySessionPanelTestId.Root)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(ZibbySessionPanelTestId.Hide));
    await waitFor(() => expect(screen.queryByTestId(ZibbyOverlayTestId.Session)).toBeNull());
    fireEvent.keyDown(window, { key: ".", code: "Period", metaKey: true });
    expect(await screen.findByTestId(ZibbyOverlayTestId.Session)).toBeInTheDocument();
  });

  it("keeps a pending approval pinned (with its live actions) and drops a decided one", async () => {
    approvalsState.pending = [{ id: "ap-pending" }];
    renderHost();
    await openOverlay();
    act(() => {
      chat.ensureConversation();
      chat.setMessages([
        msg({
          id: "a1",
          role: "assistant",
          text: "x",
          toolEvents: [
            { name: "w", status: "ok", widget: { kind: "approval", approvalId: "ap-pending" } },
            { name: "w", status: "ok", widget: { kind: "approval", approvalId: "ap-done" } },
          ],
        }),
      ]);
    });
    const pinned = await screen.findByTestId(`${ZibbySessionPanelTestId.Section}-pinned`);
    const cards = within(pinned).getAllByTestId("chat-approval-widget-card");
    expect(cards).toHaveLength(1);
    expect(within(cards[0]!).getByTestId("chat-approval-widget-approve")).toBeInTheDocument();
  });

  it("⌘1–9 opens pinned item N; ↑↓ in the breadcrumb step through the pinned list", async () => {
    renderHost();
    await openOverlay();
    act(() => {
      chat.ensureConversation();
      chat.setMessages([
        msg({
          id: "a1",
          role: "assistant",
          text: "x",
          toolEvents: [
            { name: "w", status: "ok", widget: { kind: "page", path: "/knowledge/brain" } },
            {
              name: "w",
              status: "ok",
              widget: { kind: "file", fileId: "0123456789abcdef", path: "/tmp/shot.png" },
            },
          ],
        }),
      ]);
    });
    await screen.findByTestId(`${ZibbySessionPanelTestId.Section}-pinned`);
    fireEvent.keyDown(window, { key: "2", code: "Digit2", metaKey: true });
    await waitFor(() => expect(chat.file?.fileId).toBe("0123456789abcdef"));
    expect(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbPosition)).toHaveTextContent(
      "2 / 2",
    );
    fireEvent.click(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbPrev));
    await waitFor(() => expect(chat.page?.path).toBe("/knowledge/brain"));
    expect(chat.file).toBeNull();
    expect(screen.getByTestId(ZibbySessionPanelTestId.BreadcrumbNext)).toBeEnabled();
  });

  it("shows the latest context usage; over 80 % it offers Compact, which sends /compact", async () => {
    engine = makeEngine({
      commands: [
        {
          name: "compact",
          description: "",
          source: "builtin",
          execution: "passthrough",
          available: true,
        },
      ],
    });
    renderHost();
    await openOverlay();
    act(() => {
      chat.ensureConversation();
      chat.setMessages([
        msg({
          id: "a1",
          role: "assistant",
          text: "x",
          usage: { contextTokens: 128000, contextWindow: 200000 },
        }),
      ]);
    });
    const ctx = await screen.findByTestId(ZibbySessionPanelTestId.Context);
    expect(ctx).toHaveTextContent("128k");
    expect(ctx).toHaveAttribute("data-warn", "false");
    expect(screen.queryByTestId("zibby-session-compact")).toBeNull();
    act(() =>
      chat.setMessages([
        msg({
          id: "a2",
          role: "assistant",
          text: "y",
          usage: { contextTokens: 172000, contextWindow: 200000 },
        }),
      ]),
    );
    await waitFor(() =>
      expect(screen.getByTestId(ZibbySessionPanelTestId.Context)).toHaveAttribute(
        "data-warn",
        "true",
      ),
    );
    fireEvent.click(screen.getByTestId("zibby-session-compact"));
    expect(engine.send).toHaveBeenCalledWith("/compact", undefined, undefined);
    // The fill it showed is stale now: hidden until the next turn reports.
    await waitFor(() => expect(screen.queryByTestId(ZibbySessionPanelTestId.Context)).toBeNull());
    // A compact divider after the last usage makes it stale: the footer goes away.
    act(() =>
      chat.setMessages([
        msg({
          id: "a2",
          role: "assistant",
          text: "y",
          usage: { contextTokens: 172000, contextWindow: 200000 },
        }),
        msg({ id: "d1", role: "assistant", text: "", divider: { kind: "compact" } }),
      ]),
    );
    await waitFor(() => expect(screen.queryByTestId(ZibbySessionPanelTestId.Context)).toBeNull());
  });

  it("an open page sits in the side slot", async () => {
    renderHost();
    await openOverlay();
    act(() => chat.openPage({ path: "/knowledge/brain" }));
    expect(await screen.findByTestId(ZibbyPagePanelTestId.Frame)).toHaveAttribute(
      "src",
      "/knowledge/brain",
    );
    fireEvent.click(screen.getByTestId(ZibbyPanelHeaderTestId.Close));
    await waitFor(() => expect(chat.page).toBeNull());
  });

  it("Alt+H toggles the history panel while open", async () => {
    renderHost();
    await openOverlay();
    const aside = () => screen.getByTestId(ZibbyOverlayTestId.History);
    expect(aside()).toHaveAttribute("aria-hidden", "false");
    fireEvent.keyDown(window, { code: "KeyH", key: "h", altKey: true });
    await waitFor(() => expect(aside()).toHaveAttribute("aria-hidden", "true"));
    fireEvent.keyDown(window, { code: "KeyH", key: "h", altKey: true });
    await waitFor(() => expect(aside()).toHaveAttribute("aria-hidden", "false"));
  });

  it("history is open on first render with empty localStorage", async () => {
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute("aria-hidden", "false");
  });

  describe("history width", () => {
    const sep = () => screen.getByRole("separator", { name: /history|historie/i });

    it("restores a stored width and clamps out-of-range or junk values", async () => {
      window.localStorage.setItem("zibby.chatHistoryWidth", "300");
      const first = renderHost();
      await openOverlay();
      expect(sep()).toHaveAttribute("aria-valuenow", "300");
      first.unmount();
      window.localStorage.setItem("zibby.chatHistoryWidth", "9999");
      const second = renderHost();
      await openOverlay();
      expect(sep()).toHaveAttribute("aria-valuenow", "480");
      second.unmount();
      window.localStorage.setItem("zibby.chatHistoryWidth", "abc");
      renderHost();
      await openOverlay();
      expect(sep()).toHaveAttribute("aria-valuenow", "248");
    });

    it("persists a keyboard resize", async () => {
      renderHost();
      await openOverlay();
      fireEvent.keyDown(sep(), { key: "ArrowRight" });
      await waitFor(() => expect(sep()).toHaveAttribute("aria-valuenow", "264"));
      expect(window.localStorage.getItem("zibby.chatHistoryWidth")).toBe("264");
    });
  });

  it("closing the history persists zibby.history.open=false and the next mount respects it", async () => {
    const user = userEvent.setup();
    const first = renderHost();
    await openOverlay();
    await user.click(screen.getByTestId(ZibbyHistoryPanelTestId.CloseButton));
    await waitFor(() =>
      expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute("aria-hidden", "true"),
    );
    expect(window.localStorage.getItem("zibby.history.open")).toBe("false");
    first.unmount();
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute("aria-hidden", "true");
  });

  it("recomputes the default when the viewport flips to phone and nothing is stored", async () => {
    let phone = false;
    const listeners = new Set<(e: MediaQueryListEvent) => void>();
    window.matchMedia = ((query: string) => ({
      get matches() {
        return query.includes("max-width") ? phone : query.includes("prefers-reduced-motion");
      },
      media: query,
      addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => {
        if (query.includes("max-width")) listeners.add(l);
      },
      removeEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => {
        listeners.delete(l);
      },
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
      onchange: null,
    })) as typeof window.matchMedia;
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute("aria-hidden", "false");
    phone = true;
    act(() => listeners.forEach((l) => l(new Event("change") as MediaQueryListEvent)));
    await waitFor(() =>
      expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute("aria-hidden", "true"),
    );
    expect(window.localStorage.getItem("zibby.history.open")).toBeNull();
  });

  it("closing the overlay does not overwrite the stored preference", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    await user.click(screen.getByTestId(ZibbyOverlayTestId.Close));
    await waitFor(() =>
      expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).not.toBeInTheDocument(),
    );
    expect(window.localStorage.getItem("zibby.history.open")).not.toBe("false");
  });

  it("Option+N starts a new chat and Option+C clears, by event.code, only while open", async () => {
    renderHost();
    fireEvent.keyDown(window, { code: "KeyN", key: "˜", altKey: true });
    fireEvent.keyDown(window, { code: "KeyC", key: "ç", altKey: true });
    expect(conversations.startNew).not.toHaveBeenCalled();
    expect(conversations.clearActive).not.toHaveBeenCalled();
    await openOverlay();
    fireEvent.keyDown(window, { code: "KeyN", key: "˜", altKey: true });
    fireEvent.keyDown(window, { code: "KeyC", key: "ç", altKey: true });
    expect(conversations.startNew).toHaveBeenCalledTimes(1);
    expect(conversations.clearActive).toHaveBeenCalledTimes(1);
  });
});

describe("ZibbyHost — orb state & status line", () => {
  it("is asleep when closed and ready when open", async () => {
    renderHost();
    expect(live.orbState).toBe("sleep");
    await openOverlay();
    expect(status()).toBe("Jsem tady");
    expect(live.orbState).toBe("ready");
    // Idle-open "ready" is not a live mic: the status dot stays the hollow idle ring.
    expect(statusDot()).toHaveClass("bg-transparent");
    expect(statusDot()).not.toHaveClass("bg-state-think");
  });

  it("follows the mic, the in-flight turn, the latest tool event and speech", async () => {
    const view = renderHost();
    await openOverlay();
    const rerender = () =>
      view.rerender(
        <ChatProvider>
          <ZibbyLiveProvider>
            <Probe />
            <ZibbyHost />
          </ZibbyLiveProvider>
        </ChatProvider>,
      );

    voice = makeVoice({ listening: true });
    rerender();
    expect(status()).toBe("Poslouchám…");
    expect(statusDot()).toHaveClass("bg-state-think");

    voice = makeVoice();
    engine = makeEngine({ thinking: true });
    rerender();
    expect(status()).toBe("Přemýšlím…");

    engine = makeEngine({
      thinking: true,
      stream: {
        ...EMPTY_STREAM,
        streaming: true,
        toolEvents: [{ name: "mcp__zibby__list_prs", status: "started" }],
      },
    });
    rerender();
    expect(status()).toBe("Hledám…");

    engine = makeEngine({
      thinking: true,
      stream: {
        ...EMPTY_STREAM,
        streaming: true,
        toolEvents: [{ name: "mcp__zibby__create_task", status: "started" }],
      },
    });
    rerender();
    expect(status()).toBe("Pracuji…");

    engine = makeEngine({
      thinking: true,
      stream: { ...EMPTY_STREAM, streaming: true, text: "Hotovo" },
    });
    voice = makeVoice({ speaking: true });
    rerender();
    expect(status()).toBe("Mluvím · mezerníkem mě přerušíš");
  });

  it("shows 'Čekám na tebe' while the last reply carries an approvals card", async () => {
    renderHost();
    await openOverlay();
    act(() =>
      chat.setMessages([
        msg({
          id: "a1",
          role: "assistant",
          text: "Tři věci čekají.",
          toolEvents: [
            { name: "show_widget", status: "ok", callId: "w-1", widget: { kind: "approvals" } },
          ],
        }),
      ]),
    );
    await waitFor(() => expect(status()).toBe("Čekám na tebe"));
    expect(live.orbState).toBe("needs");
  });

  it("flashes done for a dispatched task and error for a failed turn, then settles", async () => {
    renderHost();
    await openOverlay();
    vi.useFakeTimers();
    try {
      act(() =>
        engineOptions?.onTurnComplete?.({
          turnId: "t1",
          text: "Spustil jsem to.",
          toolEvents: [{ name: "mcp__zibby__create_task", status: "ok", runRef: "run_1" }],
        }),
      );
      expect(live.orbState).toBe("done");
      act(() => vi.advanceTimersByTime(1600));
      expect(live.orbState).toBe("ready");

      act(() => engineOptions?.onTurnError?.("boom"));
      expect(live.orbState).toBe("error");
      act(() => vi.advanceTimersByTime(1600));
      expect(live.orbState).toBe("ready");
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes paused while the browser is offline", async () => {
    renderHost();
    await openOverlay();
    act(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
      window.dispatchEvent(new Event("offline"));
    });
    await waitFor(() => expect(status()).toBe("Pozastaveno"));
    act(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(live.orbState).toBe("ready"));
  });

  it("shows the live transcript in the voice dock (interim muted) and the mic hint", async () => {
    voice = makeVoice({
      listening: true,
      transcript: { final: "A ten rebase předej", interim: "agentovi" },
      hint: "tooShort",
    });
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyVoiceDockTestId.Transcript)).toHaveTextContent(
      "A ten rebase předej agentovi",
    );
    expect(screen.getByTestId(ZibbyVoiceDockTestId.Interim)).toHaveTextContent("agentovi");
    // Shown once: the overlay's live line stays empty.
    expect(screen.getByTestId(ZibbyOverlayTestId.Live)).toBeEmptyDOMElement();
    expect(screen.getByTestId(ZibbyOverlayTestId.Hint)).toHaveTextContent(
      "Drž tlačítko po celou dobu, co mluvíš.",
    );
  });

  it("keeps the transcript in the live line while the utterance is finalizing", async () => {
    voice = makeVoice({ listening: false, transcript: { final: "pošli to", interim: "" } });
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.Live)).toHaveTextContent("pošli to");
  });

  it("returns focus to the composer input when listening ends, not to a queue button", async () => {
    engine = makeEngine({
      queued: [{ turnId: "q1", text: "later", at: "2026-11-15T17:34:00.000Z" }],
    });
    const view = renderHost();
    await openOverlay();
    const rerender = () =>
      view.rerender(
        <ChatProvider>
          <ZibbyLiveProvider>
            <Probe />
            <ZibbyHost />
          </ZibbyLiveProvider>
        </ChatProvider>,
      );
    voice = makeVoice({ listening: true });
    rerender();
    focusInput.mockClear();
    voice = makeVoice();
    rerender();
    await waitFor(() => expect(focusInput).toHaveBeenCalled());
  });

  it("says in the hint that the API is not responding, since it covers the app's notice", async () => {
    apiUnreachable = true;
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.Hint)).toHaveTextContent("API neodpovídá");
  });

  it("shows the microphone error as the hint", async () => {
    voice = makeVoice({ error: "mic-denied" });
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.Hint)).toHaveTextContent(
      "Přístup k mikrofonu je zablokovaný",
    );
  });
});

describe("ZibbyHost — thread", () => {
  const subagentThread = () =>
    chat.setMessages([
      msg({
        id: "a1",
        role: "assistant",
        text: "main reply",
        toolEvents: [{ name: "Agent", status: "ok", callId: "c1", summary: "research" }],
        subagentLogs: [{ callId: "c1", entries: [{ kind: "text", text: "sub output" }] }],
      }),
    ]);

  it("a subagent row opens its log in the thread; up goes back to the main thread", async () => {
    engine = makeEngine({ activeSubagent: "c1" });
    renderHost();
    await openOverlay();
    act(() => subagentThread());
    expect(screen.getByText("sub output")).toBeInTheDocument();
    expect(screen.queryByText("main reply")).toBeNull();
    // Nothing runs, so the section starts folded.
    fireEvent.click(screen.getByTestId(`${ZibbySessionPanelTestId.SectionToggle}-agents`));
    fireEvent.click(screen.getByRole("button", { name: "Otevřít subagenta research" }));
    expect(engine.setActiveSubagent).toHaveBeenCalledWith("c1");
    fireEvent.click(screen.getByText("Zpět do hlavní session"));
    expect(engine.setActiveSubagent).toHaveBeenCalledWith(null);
  });

  it("an open subagent no longer in the thread falls back to the main thread", async () => {
    engine = makeEngine({ activeSubagent: "gone" });
    renderHost();
    await openOverlay();
    act(() => subagentThread());
    expect(screen.getByText("main reply")).toBeInTheDocument();
    expect(screen.queryByText("sub output")).toBeNull();
  });

  it("shows the empty hint and the starter suggestions on an empty thread", async () => {
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyThreadTestId.Empty)).toHaveTextContent(
      "Napiš zprávu, nadiktuj ji, nebo sem přetáhni soubory.",
    );
    expect(screen.getByTestId(ZibbyOverlayTestId.Suggestions)).toBeInTheDocument();
  });

  it("a suggestion sends its text as a message", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    await user.click(screen.getByText("Co čeká na schválení?"));
    expect(engine.send).toHaveBeenCalledWith("Co čeká na schválení?", undefined, undefined);
  });

  it("renders user and assistant turns, markdown, the widget card and the live streaming turn", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    act(() =>
      chat.setMessages([
        msg({ id: "u1", role: "user", text: "Co mě čeká?" }),
        msg({
          id: "a1",
          role: "assistant",
          text: "Máš **tři** věci.",
          toolEvents: [
            { name: "show_widget", status: "ok", callId: "w-1", widget: { kind: "ci" } },
          ],
        }),
      ]),
    );
    expect(screen.queryByTestId(ZibbyOverlayTestId.Suggestions)).not.toBeInTheDocument();
    const userBubble = screen.getByTestId(ChatMessageTestId.UserBubble);
    expect(userBubble).toHaveTextContent("Co mě čeká?");
    // Persisted turn, origin unknown → just the time.
    expect(within(userBubble).getByTestId(ChatMessageTestId.Meta)).toHaveTextContent(
      /^\d{1,2}:\d{2}$/,
    );
    const assistant = screen.getByTestId(ChatMessageTestId.AssistantBubble);
    expect(within(assistant).getByText("tři").tagName).toBe("STRONG");
    expect(within(assistant).queryByTestId(ZibbyBubbleTestId.Avatar)).not.toBeInTheDocument();
    // Widget cards send follow-ups through the same path as typed messages.
    await user.click(screen.getByTestId("widget-card"));
    expect(engine.send).toHaveBeenCalledWith("fix it", undefined, undefined);
  });

  it("shows the live streaming turn with its caret, and the thinking dots before any token", async () => {
    const view = renderHost();
    await openOverlay();
    engine = makeEngine({ thinking: true });
    view.rerender(
      <ChatProvider>
        <ZibbyLiveProvider>
          <Probe />
          <ZibbyHost />
        </ZibbyLiveProvider>
      </ChatProvider>,
    );
    expect(screen.getByTestId(ChatTranscriptTestId.ThinkingTurn)).toBeInTheDocument();

    engine = makeEngine({
      thinking: true,
      stream: { ...EMPTY_STREAM, streaming: true, text: "Dívám se na" },
    });
    view.rerender(
      <ChatProvider>
        <ZibbyLiveProvider>
          <Probe />
          <ZibbyHost />
        </ZibbyLiveProvider>
      </ChatProvider>,
    );
    expect(screen.getByTestId(ZibbyBubbleTestId.Caret)).toBeInTheDocument();
    expect(screen.getByText("Dívám se na")).toBeInTheDocument();
  });

  it("marks the reply Zibby was interrupted in with a trailing …", async () => {
    voice = makeVoice({ interruptedId: "a1" });
    renderHost();
    await openOverlay();
    act(() => chat.setMessages([msg({ id: "a1", role: "assistant", text: "Máš tři věci" })]));
    expect(screen.getByTestId(ChatMessageTestId.Interrupted)).toBeInTheDocument();
  });

  it("CREATE TASK hands the conversation up to the reply to the new-task sheet", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    act(() => {
      chat.setConversationId("conv-1");
      chat.setMessages([msg({ id: "a1", role: "assistant", text: "Navrhuju tohle." })]);
    });
    await user.click(await screen.findByTestId(ChatMessageTestId.CreateTaskButton));
    expect(handoffMutate).toHaveBeenCalledWith(
      { body: { conversationId: "conv-1", upToMessageId: "a1" } },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
    );
    const { onSuccess } = handoffMutate.mock.calls[0]?.[1] as {
      onSuccess: (res: { status: number; body: { text: string } }) => void;
    };
    act(() => onSuccess({ status: 200, body: { text: "Hand-off text" } }));
    expect(openNewTask).toHaveBeenCalledWith({ text: "Hand-off text" });
  });

  it("CREATE TASK falls back to the reply plus a conversation pointer when the hand-off fails, and carries the department entry", async () => {
    const user = userEvent.setup();
    renderHost();
    act(() => {
      chat.setConversationId("conv-1");
      chat.setDockTarget({ kind: "department", id: "dev", name: "Dev" });
      chat.setMessages([msg({ id: "a1", role: "assistant", text: "Navrhuju tohle." })]);
    });
    await openOverlay();
    await user.click(await screen.findByTestId(ChatMessageTestId.CreateTaskButton));
    const { onError } = handoffMutate.mock.calls[0]?.[1] as { onError: () => void };
    act(() => onError());
    const preset = openNewTask.mock.calls[0]?.[0] as { text: string; entry: string };
    expect(preset.entry).toBe("dev");
    expect(preset.text).toContain("Navrhuju tohle.");
    expect(preset.text).toContain("conversation conv-1");
  });
});

describe("ZibbyHost — composer & voice", () => {
  it("configures the rich composer like the old dock did", async () => {
    renderHost();
    await openOverlay();
    expect(composerProps).toMatchObject({
      multipleTargets: true,
      allowSkillMentions: true,
      showAttach: true,
      maxRows: 6,
      scopeKinds: ["project", "team", "company"],
      placeholder: "nebo napiš…",
    });
    expect(screen.getByTestId(ZibbyComposerTestId.ModelPicker)).toBeInTheDocument();
    // `#` scope and `/` skill tags ride into the engine.
    composerProps?.onScopeChange?.("project", "p1");
    composerProps?.onSkillsChange?.(["tdd", "code-reviewer"]);
    expect(engine.setScope).toHaveBeenCalledWith("project", "p1");
    expect(engine.setSkillIds).toHaveBeenCalledWith(["tdd", "code-reviewer"]);
  });

  it("sends typed text with its mentions and attachments, marked 'napsáno'", async () => {
    const view = renderHost();
    await openOverlay();
    const mentions: TaskTarget[] = [{ kind: "agent", id: "builder", name: "Builder" }];
    const attachments = { attachmentSetId: "set_1", files: [{ name: "a.txt", size: 2 }] };
    act(() => composerProps?.onSubmit("ahoj @Builder", undefined, attachments, mentions));
    expect(engine.send).toHaveBeenCalledWith("ahoj @Builder", mentions, attachments);

    // The engine appended the optimistic user message under the returned id.
    act(() => chat.setMessages([msg({ id: "u-sent", role: "user", text: "ahoj @Builder" })]));
    expect(screen.getByTestId(ChatMessageTestId.Meta)).toHaveTextContent(/^napsáno · /);
    view.unmount();
  });

  it("a voice utterance lands in the composer draft for editing, nothing is sent; sending it later is marked 'přepis'", async () => {
    renderHost();
    await openOverlay();
    act(() => voiceOptions?.onUtterance("Co mě dneska čeká"));
    expect(engine.send).not.toHaveBeenCalled();
    expect(screen.getByTestId("stub-injected-text")).toHaveTextContent("Co mě dneska čeká");
    act(() => composerProps?.onInjectedTextConsumed?.());
    expect(screen.getByTestId("stub-injected-text")).toHaveTextContent("");
    act(() => composerProps?.onSubmit("Co mě dneska čeká dnes"));
    expect(engine.send).toHaveBeenCalledWith("Co mě dneska čeká dnes", undefined, undefined);
    act(() => chat.setMessages([msg({ id: "u-sent", role: "user", text: "x" })]));
    expect(screen.getByTestId(ChatMessageTestId.Meta)).toHaveTextContent(/^přepis · /);
  });

  it("a store prefill (palette 'Ask Zibby') lands in the composer once, is cleared and never sent", async () => {
    renderHost();
    act(() => {
      chat.setInitialText("why is ci red");
      chat.open();
    });
    await screen.findByTestId(ZibbyOverlayTestId.Root);
    await waitFor(() =>
      expect(screen.getByTestId("stub-injected-text")).toHaveTextContent("why is ci red"),
    );
    expect(chat.initialText).toBeNull();
    expect(engine.send).not.toHaveBeenCalled();
    act(() => composerProps?.onInjectedTextConsumed?.());
    expect(screen.getByTestId("stub-injected-text")).toHaveTextContent("");
  });

  it("focuses the composer input every time the overlay opens", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    expect(focusInput).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId(ZibbyOverlayTestId.Root)).not.toBeInTheDocument(),
    );
    await openOverlay();
    expect(focusInput).toHaveBeenCalledTimes(2);
  });

  it("the voice button says 'Hlas nedostupný' when no voice exists", async () => {
    voice = makeVoice({ ttsAvailable: false });
    renderHost();
    await openOverlay();
    const mute = screen.getByTestId(ZibbyOverlayFooterTestId.Mute);
    expect(mute).toHaveTextContent("Hlas nedostupný");
    expect(mute).toBeDisabled();
  });

  it("bare Space talks while the overlay is open (pressTalk on down, releaseTalk on up)", async () => {
    renderHost();
    await openOverlay();
    fireEvent.keyDown(document.body, { code: "Space", key: " " });
    expect(voice.pressTalk).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(document.body, { code: "Space", key: " " });
    expect(voice.releaseTalk).toHaveBeenCalledTimes(1);
  });

  it("Space in a text field stays a space", async () => {
    renderHost();
    await openOverlay();
    const field = document.createElement("textarea");
    document.body.append(field);
    fireEvent.keyDown(field, { code: "Space", key: " " });
    expect(voice.pressTalk).not.toHaveBeenCalled();
    field.remove();
  });

  it("the PTT button is hold in ptt mode (press talks, release sends) and tap in hands-free", async () => {
    const view = renderHost();
    await openOverlay();
    const ptt = screen.getByTestId(ZibbyComposerTestId.Ptt);
    expect(ptt).toHaveAccessibleName("Drž a mluv");
    expect(ptt).toHaveAttribute("aria-pressed", "false");
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseLeft>]", target: ptt });
    expect(voice.pressTalk).toHaveBeenCalledTimes(1);
    await user.pointer({ keys: "[/MouseLeft]" });
    expect(voice.releaseTalk).toHaveBeenCalledTimes(1);

    voice = makeVoice({ mode: "handsfree" });
    view.rerender(
      <ChatProvider>
        <ZibbyLiveProvider>
          <Probe />
          <ZibbyHost />
        </ZibbyLiveProvider>
      </ChatProvider>,
    );
    const tap = screen.getByTestId(ZibbyComposerTestId.Ptt);
    expect(tap).toHaveAccessibleName("Ťukni a mluv");
  });

  it("hands-free listening without speech lets the orb show thinking; speech shows listen", async () => {
    voice = makeVoice({ mode: "handsfree", listening: true, hearing: false });
    const view = renderHost();
    await openOverlay();
    await waitFor(() => expect(live.orbState).toBe("ready"));
    voice = makeVoice({ mode: "handsfree", listening: true, hearing: true });
    view.rerender(
      <ChatProvider>
        <ZibbyLiveProvider>
          <Probe />
          <ZibbyHost />
        </ZibbyLiveProvider>
      </ChatProvider>,
    );
    await waitFor(() => expect(live.orbState).toBe("listen"));
  });

  it("push-to-talk with the mic live shows listen even before speech is heard", async () => {
    voice = makeVoice({ mode: "ptt", listening: true, hearing: false });
    renderHost();
    await openOverlay();
    await waitFor(() => expect(live.orbState).toBe("listen"));
  });

  it("auto-speaks a completed reply while open and voice is on", async () => {
    renderHost();
    await openOverlay();
    act(() => engineOptions?.onTurnComplete?.({ turnId: "t1", text: "Hotovo.", toolEvents: [] }));
    expect(voice.speak).toHaveBeenCalledWith("t1", "Hotovo.");
  });

  it("does not auto-speak while muted, while closed, or for an empty reply", async () => {
    voice = makeVoice({ muted: true });
    renderHost();
    act(() => engineOptions?.onTurnComplete?.({ turnId: "t0", text: "Zavřeno.", toolEvents: [] }));
    expect(voice.speak).not.toHaveBeenCalled(); // closed
    await openOverlay();
    act(() => engineOptions?.onTurnComplete?.({ turnId: "t1", text: "Ticho.", toolEvents: [] }));
    expect(voice.speak).not.toHaveBeenCalled(); // muted
  });

  it("the footer switches talk mode, toggles the voice and shows the real shortcut", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    await user.click(screen.getByRole("button", { name: "Hands-free" }));
    expect(voice.setMode).toHaveBeenCalledWith("handsfree");
    await user.click(screen.getByTestId(ZibbyOverlayFooterTestId.Mute));
    expect(voice.setMuted).toHaveBeenCalledWith(true);
    expect(screen.getByTestId(ZibbyOverlayTestId.Footer)).toHaveTextContent(
      "Esc zavře · Alt Space vyvolá · soubory přetáhni kamkoli",
    );
  });

  it("the footer stop square interrupts the reading", async () => {
    voice = makeVoice({ speaking: true });
    renderHost();
    await openOverlay();
    await userEvent.setup().click(screen.getByTestId(ZibbyOverlayFooterTestId.StopSpeaking));
    expect(voice.interrupt).toHaveBeenCalledTimes(1);
  });

  it("shows the muted label and no hint of voice when voice is off", async () => {
    voice = makeVoice({ muted: true });
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayFooterTestId.Mute)).toHaveTextContent(
      "Hlas vypnutý · jen text",
    );
  });

  it("the explicit target and about chips are shown and clearable", async () => {
    const user = userEvent.setup();
    renderHost();
    const about: ChatAbout = { kind: "pr", id: "47385", label: "PR #47385" };
    act(() => {
      chat.setDockTarget({ kind: "department", id: "dev", name: "Dev" });
      chat.setAbout(about);
    });
    await openOverlay();
    const aboutChip = screen.getByTestId(ZibbyContextChipsTestId.AboutChip);
    expect(within(aboutChip).getByTestId(ZibbyContextChipTestId.Label)).toHaveTextContent("O čem");
    expect(within(aboutChip).getByTestId(ZibbyContextChipTestId.Text)).toHaveTextContent(
      "PR #47385",
    );
    expect(within(aboutChip).getByRole("button")).toHaveAccessibleName(/\S/);
    // The chips live inside the composer card (top row), not above it.
    expect(screen.getByTestId(ZibbyComposerBarTestId.Top)).toContainElement(aboutChip);
    expect(screen.getByTestId(ZibbyOverlayTestId.Dock)).toContainElement(aboutChip);
    await user.click(
      within(screen.getByTestId(ZibbyContextChipsTestId.TargetChip)).getByRole("button"),
    );
    expect(chat.dockTarget).toBeNull();
    await user.click(
      within(screen.getByTestId(ZibbyContextChipsTestId.AboutChip)).getByRole("button"),
    );
    expect(chat.about).toBeNull();
  });
});

describe("ZibbyHost — conversations", () => {
  it("the header shows the title; New conversation, the menu actions and rename call the hook", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    act(() => chat.setMessages([msg({ id: "u1", role: "user", text: "x" })]));
    expect(screen.getByTestId(ZibbyPresenceTestId.Title)).toHaveTextContent("Nový chat");

    await user.click(screen.getByTestId(ZibbyOverlayHeaderTestId.New));
    expect(conversations.startNew).toHaveBeenCalled();

    const openMenu = () => user.click(screen.getByTestId(ZibbyTopBarMenuTestId.Trigger));
    await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Vyčistit" }));
    expect(conversations.clearActive).toHaveBeenCalled();

    await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Smazat chat" }));
    expect(conversations.remove).toHaveBeenCalledWith("conv-1");

    await openMenu();
    await user.click(screen.getByRole("menuitem", { name: "Přejmenovat" }));
    const input = await screen.findByTestId(ZibbyPresenceTestId.TitleInput);
    await user.clear(input);
    await user.type(input, "Moje téma{Enter}");
    expect(conversations.rename).toHaveBeenCalledWith("conv-1", "Moje téma");
  });

  it("Clear is disabled on an empty thread; actions are disabled while a turn is in flight", async () => {
    const user = userEvent.setup();
    conversations = makeConversations({ busy: true });
    engine = makeEngine({ thinking: true });
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayHeaderTestId.New)).toBeDisabled();
    await user.click(screen.getByTestId(ZibbyTopBarMenuTestId.Trigger));
    expect(screen.getByRole("menuitem", { name: "Vyčistit" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "Smazat chat" })).toBeDisabled();
  });

  it("the history panel lists the groups, opens a conversation and searches", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    const panel = screen.getByTestId(ZibbyOverlayTestId.History);
    expect(within(panel).getByText("Rebase #47385")).toBeInTheDocument();
    await user.click(within(panel).getByText("Rebase #47385"));
    expect(conversations.open).toHaveBeenCalledWith("conv-2");
    await user.type(within(panel).getByPlaceholderText("Hledat v chatech…"), "r");
    expect(conversations.setQuery).toHaveBeenCalled();
  });

  it("the history panel still switches conversations while a turn is in flight (parallel sessions)", async () => {
    const user = userEvent.setup();
    conversations = makeConversations({ busy: true });
    renderHost();
    await openOverlay();
    await user.click(
      within(screen.getByTestId(ZibbyOverlayTestId.History)).getByText("Rebase #47385"),
    );
    expect(conversations.open).toHaveBeenCalledWith("conv-2");
  });

  it("does not delete a running row (active or not) and disables its delete button", async () => {
    const user = userEvent.setup();
    conversations = makeConversations({
      busy: false,
      groups: [
        {
          label: "Dnes",
          items: [
            { id: "conv-1", title: "Nový chat", time: "teď", active: true, status: "running" },
            {
              id: "conv-2",
              title: "Rebase #47385",
              time: "09:12",
              active: false,
              status: "running",
            },
            { id: "conv-3", title: "Hotovo", time: "08:00", active: false, status: "done" },
          ],
        },
      ],
    });
    renderHost();
    await openOverlay();
    const panel = within(screen.getByTestId(ZibbyOverlayTestId.History));
    const blocked = panel.getByTestId(`${ZibbyHistoryPanelTestId.DeleteButton}-conv-2`);
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAccessibleName("Před smazáním zastav „Rebase #47385“");
    await user.click(panel.getByTestId(`${ZibbyHistoryPanelTestId.DeleteButton}-conv-1`));
    await user.click(blocked);
    expect(conversations.remove).not.toHaveBeenCalled();
    await user.click(panel.getByTestId(`${ZibbyHistoryPanelTestId.DeleteButton}-conv-3`));
    expect(conversations.remove).toHaveBeenCalledWith("conv-3");
  });

  it("polls sessions only while the overlay is open", async () => {
    renderHost();
    expect(useConversationsOptions.at(-1)?.active).toBe(false);
    await openOverlay();
    expect(useConversationsOptions.at(-1)?.active).toBe(true);
  });

  it("shows session status, elapsed time and a working Stop on running rows", async () => {
    const user = userEvent.setup();
    conversations = makeConversations({
      groups: [
        {
          label: "Dnes",
          items: [
            {
              id: "conv-1",
              title: "Nový chat",
              time: "teď",
              active: true,
              status: "running",
              elapsed: "3:12",
            },
            {
              id: "conv-2",
              title: "Rebase #47385",
              time: "09:12",
              active: false,
              status: "waiting",
            },
          ],
        },
      ],
    });
    renderHost();
    await openOverlay();
    const panel = within(screen.getByTestId(ZibbyOverlayTestId.History));
    expect(panel.getByTestId(`${ZibbyHistoryPanelTestId.RowStatus}-conv-1`)).toHaveTextContent(
      "Běží",
    );
    expect(panel.getByTestId(`${ZibbyHistoryPanelTestId.RowElapsed}-conv-1`)).toHaveTextContent(
      "3:12",
    );
    expect(panel.getByTestId(`${ZibbyHistoryPanelTestId.RowStatus}-conv-2`)).toHaveTextContent(
      "Čeká na tebe",
    );
    expect(
      panel.queryByTestId(`${ZibbyHistoryPanelTestId.RowStop}-conv-2`),
    ).not.toBeInTheDocument();
    await user.click(panel.getByTestId(`${ZibbyHistoryPanelTestId.RowStop}-conv-1`));
    expect(conversations.stop).toHaveBeenCalledWith("conv-1");
    expect(conversations.open).not.toHaveBeenCalled();
  });

  it("shows the toast with its Vrátit action wired to undo", async () => {
    const undo = vi.fn();
    conversations = makeConversations({ toast: { message: "Chat vyčištěn", undo } });
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyToastTestId.Message)).toHaveTextContent("Chat vyčištěn");
    await user.click(screen.getByTestId(ZibbyToastTestId.Action));
    expect(undo).toHaveBeenCalled();
  });

  it("a toast without undo has no action", async () => {
    conversations = makeConversations({ toast: { message: "Hotovo" } });
    renderHost();
    await openOverlay();
    expect(screen.queryByTestId(ZibbyToastTestId.Action)).not.toBeInTheDocument();
  });
});

describe("ZibbyHost — files dragged anywhere", () => {
  function dragFiles(target: EventTarget, type: string, files: File[] = []) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["Files"], files, dropEffect: "none" },
    });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  }

  it("a file dragged over the closed app summons Zibby with the drop zone", async () => {
    renderHost();
    expect(chat.dockOpen).toBe(false);
    dragFiles(window, "dragenter");
    await screen.findByTestId(ZibbyOverlayTestId.Root);
    expect(chat.dockOpen).toBe(true);
    expect(screen.getByTestId(ZibbyOverlayTestId.Drop)).toHaveTextContent("Pusť soubory sem");
    // The orb listens and the status line says what to do.
    expect(status()).toBe("Pusť soubory, přečtu je");
  });

  it("dropping hands the files (max 10) to the composer's own upload", async () => {
    renderHost();
    dragFiles(window, "dragenter");
    await screen.findByTestId(ZibbyOverlayTestId.Root);
    const files = Array.from({ length: 12 }, (_, i) => new File(["x"], `f${i}.txt`));
    dragFiles(screen.getByTestId(ZibbyOverlayTestId.Root), "drop", files);
    const injected = screen.getByTestId("stub-injected-files").textContent ?? "";
    expect(injected.split(",")).toHaveLength(10);
    expect(injected.startsWith("f0.txt,f1.txt")).toBe(true);
    expect(screen.queryByTestId(ZibbyOverlayTestId.Drop)).not.toBeInTheDocument();
    act(() => composerProps?.onInjectedFilesConsumed?.());
    expect(screen.getByTestId("stub-injected-files")).toHaveTextContent("");
  });

  it("a path dragged out of the folder panel becomes the chat's about context, not an upload", async () => {
    renderHost();
    await openOverlay();
    const drop = (payload: unknown) => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        value: {
          types: [ZIBBY_PATH_MIME],
          files: [],
          getData: (type: string) => (type === ZIBBY_PATH_MIME ? JSON.stringify(payload) : ""),
        },
      });
      act(() => {
        screen.getByTestId(ZibbyOverlayTestId.Root).dispatchEvent(event);
      });
      return event;
    };
    const event = drop([{ path: "/u/proj/src", kind: "dir" }]);
    expect(event.defaultPrevented).toBe(true);
    expect(chat.about).toMatchObject({
      kind: "path",
      id: "/u/proj/src",
      label: "src",
      details: "folder: /u/proj/src",
    });
    expect(screen.getByTestId("stub-injected-files")).toHaveTextContent("");
    expect(
      within(screen.getByTestId(ZibbyContextChipsTestId.AboutChip)).getByTestId(
        ZibbyContextChipTestId.Text,
      ),
    ).toHaveTextContent("src");

    // A second drop adds to the attached entries.
    drop([{ path: "/u/proj/a.md", kind: "file" }]);
    expect(chat.about?.details).toBe("folder: /u/proj/src\nfile: /u/proj/a.md");
    expect(chat.about?.label).toBe("2 položky");
  });

  it("ignores drags that carry no files", () => {
    renderHost();
    const event = new Event("dragenter", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { types: ["text/plain"] } });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(chat.dockOpen).toBe(false);
  });
});

describe("ZibbyHost — phone", () => {
  it("uses the large round push-to-talk button and drops the shortcut hint", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width") || query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
      onchange: null,
    })) as typeof window.matchMedia;
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyComposerTestId.Ptt).className).toContain("h-[76px]");
    expect(screen.getByTestId(ZibbyOverlayTestId.Footer)).not.toHaveTextContent("Esc zavře");
    // Top bar actions collapse to icons.
    expect(screen.getByTestId(ZibbyOverlayHeaderTestId.New)).toHaveAccessibleName("Nový chat");
    expect(screen.getByTestId(ZibbyOverlayHeaderTestId.New)).toHaveTextContent("");
    // No strip on a phone: the header carries the history toggle.
    const toggle = screen.getByTestId(ZibbyOverlayHeaderTestId.History);
    expect(toggle).toHaveAccessibleName("Historie");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});

describe("ZibbyHost — queue and stop", () => {
  it("keeps the composer enabled while a turn runs: Enter still sends (the server queues it)", async () => {
    engine = makeEngine({ thinking: true });
    renderHost();
    await openOverlay();
    expect(composerProps?.submitDisabled).toBeFalsy();
    act(() => composerProps?.onSubmit("next thing"));
    expect(engine.send).toHaveBeenCalledWith("next thing", undefined, undefined);
  });

  it("renders the model picker trigger as mono text", async () => {
    renderHost();
    await openOverlay();
    const trigger = within(screen.getByTestId(ZibbyComposerTestId.ModelPicker)).getByTestId(
      DropdownTestId.Trigger,
    );
    expect(trigger).toHaveClass("!font-mono", "!text-ink-2", "border-transparent");
  });

  it("shows Stop only while a turn runs, and it stops the turn", async () => {
    const user = userEvent.setup();
    const view = renderHost();
    await openOverlay();
    expect(screen.queryByTestId(ZibbyComposerTestId.Stop)).not.toBeInTheDocument();
    view.unmount();

    engine = makeEngine({ thinking: true });
    renderHost();
    await openOverlay();
    await user.click(screen.getByTestId(ZibbyComposerTestId.Stop));
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it("shows the queued messages as pending bubbles in the thread, not in the composer", async () => {
    const user = userEvent.setup();
    engine = makeEngine({
      thinking: true,
      queued: [
        { turnId: "q1", text: "first later", at: "2026-01-01T00:00:00.000Z" },
        { turnId: "q2", text: "second later", at: "2026-01-01T00:00:01.000Z" },
      ],
    });
    renderHost();
    await openOverlay();
    const thread = screen.getByTestId(ZibbyOverlayTestId.Thread);
    const items = within(thread).getAllByTestId(ZibbyThreadTestId.Pending);
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("first later");
    expect(within(thread).queryByTestId(ZibbyThreadTestId.PendingSend)).not.toBeInTheDocument();
    await user.click(within(items[1]!).getByTestId(ZibbyThreadTestId.PendingRemove));
    expect(engine.removeQueued).toHaveBeenCalledWith("q2");
  });

  it("a held queue offers Send on the first pending bubble, which resumes it", async () => {
    const user = userEvent.setup();
    engine = makeEngine({
      queueHeld: true,
      queued: [{ turnId: "q1", text: "held one", at: "2026-01-01T00:00:00.000Z" }],
    });
    renderHost();
    await openOverlay();
    await user.click(screen.getByTestId(ZibbyThreadTestId.PendingSend));
    expect(engine.resumeQueue).toHaveBeenCalledTimes(1);
  });

  it("hands the commands to the composer", async () => {
    const commands: ChatCommand[] = [
      {
        name: "compact",
        description: "x",
        source: "builtin",
        execution: "passthrough",
        available: true,
      },
    ];
    engine = makeEngine({ commands });
    renderHost();
    await openOverlay();
    expect(composerProps?.slashCommands).toEqual(commands);
  });
});

describe("ZibbyHost — v2 frame", () => {
  it("puts the title and the status line into the header presence; the overlay owns close", async () => {
    renderHost();
    await openOverlay();
    const presence = screen.getByTestId(ZibbyOverlayTestId.Presence);
    expect(presence).toContainElement(screen.getByTestId(ZibbyHostTestId.Status));
    expect(within(presence).getByTestId(ZibbyPresenceTestId.Title)).toHaveTextContent("Nový chat");
    expect(screen.getByTestId(ZibbyOverlayTestId.Close)).toHaveAccessibleName("Zavřít (Esc)");
    expect(screen.queryByTestId(ZibbyPresenceTestId.Elapsed)).toBeNull();
  });

  it("shows the elapsed time while a turn runs, hidden from the live region", async () => {
    engine = makeEngine({ thinking: true });
    renderHost();
    await openOverlay();
    const elapsed = screen.getByTestId(ZibbyPresenceTestId.Elapsed);
    expect(elapsed).toHaveTextContent("0:00");
    expect(elapsed).toHaveAttribute("aria-hidden", "true");
  });

  it("while listening the voice dock replaces the composer: state line, transcript, hints", async () => {
    voice = makeVoice({ listening: true, transcript: { final: "Co mě čeká", interim: "" } });
    renderHost();
    await openOverlay();
    const dock = screen.getByTestId(ZibbyOverlayTestId.VoiceDock);
    expect(within(dock).getByTestId(ZibbyVoiceDockTestId.Status)).toHaveTextContent(
      "Poslouchám · čeština",
    );
    expect(within(dock).getByTestId(ZibbyVoiceDockTestId.Transcript)).toHaveTextContent(
      "Co mě čeká",
    );
    const hints = within(dock).getByTestId(ZibbyVoiceDockTestId.Hints);
    expect(hints).toHaveTextContent("pusť Space = odeslat");
    expect(hints).toHaveTextContent("Esc zrušit");
    expect(screen.getByTestId("command-line-stub")).not.toBeVisible();
  });

  it("hands-free has no button to release, so the dock offers send and cancel", async () => {
    const user = userEvent.setup();
    voice = makeVoice({ listening: true, mode: "handsfree" });
    renderHost();
    await openOverlay();
    const hints = screen.getByTestId(ZibbyVoiceDockTestId.Hints);
    expect(hints).not.toHaveTextContent("pusť Space");
    await user.click(within(hints).getByTestId(ZibbyHostTestId.VoiceSend));
    expect(voice.stopTalk).toHaveBeenCalledOnce();
    await user.click(within(hints).getByTestId(ZibbyHostTestId.VoiceCancel));
    expect(voice.cancelTalk).toHaveBeenCalledOnce();
  });

  it("Esc while listening cancels the talk and keeps the overlay open", async () => {
    voice = makeVoice({ listening: true });
    renderHost();
    await openOverlay();
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(voice.cancelTalk).toHaveBeenCalledOnce();
    expect(chat.dockOpen).toBe(true);
    expect(screen.getByTestId(ZibbyOverlayTestId.Root)).toBeInTheDocument();
  });

  it("holding talk with a side panel open still shows the voice dock", async () => {
    voice = makeVoice({ listening: true });
    renderHost();
    await openOverlay();
    act(() => chat.openPage({ path: "/knowledge/brain" }));
    await screen.findByTestId(ZibbyPagePanelTestId.Frame);
    expect(screen.getByTestId(ZibbyOverlayTestId.VoiceDock)).toBeVisible();
    expect(screen.getByTestId("command-line-stub")).not.toBeVisible();
  });

  it("talking in full mode drops the side panel back to split, so the voice dock shows", async () => {
    voice = makeVoice({ listening: true });
    renderHost();
    await openOverlay();
    act(() => {
      chat.openPage({ path: "/knowledge/brain" });
      chat.setCanvasMode("full");
    });
    await waitFor(() => expect(chat.canvasMode).toBe("split"));
    expect(screen.getByTestId(ZibbyOverlayTestId.VoiceDock)).toBeVisible();
  });

  it("a fresh conversation renders the empty orb and the suggestions; a message ends it", async () => {
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.EmptyOrb)).toBeInTheDocument();
    expect(screen.getByTestId(ZibbyOverlayTestId.Suggestions)).toBeInTheDocument();
    act(() => chat.setMessages([msg({ id: "u1", role: "user", text: "x" })]));
    expect(screen.queryByTestId(ZibbyOverlayTestId.EmptyOrb)).toBeNull();
  });

  it("a needs state marks the header", async () => {
    renderHost();
    await openOverlay();
    expect(screen.getByTestId(ZibbyOverlayTestId.Header)).toHaveAttribute("data-needs", "false");
    act(() =>
      chat.setMessages([
        msg({
          id: "a1",
          role: "assistant",
          text: "x",
          toolEvents: [{ name: "w", status: "ok", widget: { kind: "approvals" } }],
        }),
      ]),
    );
    await waitFor(() =>
      expect(screen.getByTestId(ZibbyOverlayTestId.Header)).toHaveAttribute("data-needs", "true"),
    );
  });

  it("the history stays expanded with a side panel open (it is not forced to the strip)", async () => {
    renderHost();
    await openOverlay();
    act(() => chat.openPage({ path: "/knowledge/brain" }));
    await screen.findByTestId(ZibbyPagePanelTestId.Frame);
    expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute("aria-hidden", "false");
    expect(screen.queryByTestId(ZibbyHistoryPanelTestId.Strip)).toBeNull();
  });

  it("expanding the strip with a side panel open keeps the panel", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    await user.click(screen.getByTestId(ZibbyHistoryPanelTestId.CloseButton));
    act(() => chat.openPage({ path: "/knowledge/brain" }));
    await screen.findByTestId(ZibbyPagePanelTestId.Frame);
    await user.click(await screen.findByTestId(ZibbyHistoryPanelTestId.StripExpand));
    expect(chat.page?.path).toBe("/knowledge/brain");
    await waitFor(() =>
      expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute(
        "aria-hidden",
        "false",
      ),
    );
  });

  it("a closed history leaves the collapsed strip, which expands it again", async () => {
    const user = userEvent.setup();
    renderHost();
    await openOverlay();
    expect(screen.queryByTestId(ZibbyHistoryPanelTestId.Strip)).toBeNull();
    await user.click(screen.getByTestId(ZibbyHistoryPanelTestId.CloseButton));
    await user.click(await screen.findByTestId(ZibbyHistoryPanelTestId.StripExpand));
    await waitFor(() =>
      expect(screen.getByTestId(ZibbyOverlayTestId.History)).toHaveAttribute(
        "aria-hidden",
        "false",
      ),
    );
  });
});
