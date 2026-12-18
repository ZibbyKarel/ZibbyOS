import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ChatCommand, ChatMessage, ChatQueue } from "@zibby/contracts";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import messageCatalog from "../../../i18n/messages/cs.json";
import { LOG_MODE_STORAGE_KEY } from "../../runs/useLogMode";
import { useChatDock } from "./useChatDock";

const cmd = (over: Partial<ChatCommand> & Pick<ChatCommand, "name">): ChatCommand => ({
  description: `${over.name} description`,
  source: "builtin",
  execution: "passthrough",
  available: true,
  ...over,
});
const COMMANDS: ChatCommand[] = [
  cmd({ name: "compact" }),
  cmd({ name: "clear", execution: "server" }),
  cmd({ name: "memory", execution: "client" }),
  cmd({ name: "model", execution: "client" }),
  cmd({ name: "context", available: false, unavailableReason: "Only on claude" }),
  cmd({ name: "focus", execution: "client" }),
  cmd({ name: "help", execution: "client" }),
];

const h = vi.hoisted(() => ({
  messages: [] as ChatMessage[],
  setModel: vi.fn(),
  setMessages: (next: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => {
    h.messages = typeof next === "function" ? next(h.messages) : next;
  },
  openFile: vi.fn(),
  openWeb: vi.fn(),
  phone: false,
  sendMutate: vi.fn(),
  runMutate: vi.fn(),
  stopMutate: vi.fn(),
  removeMutate: vi.fn(),
  resumeMutate: vi.fn(),
  memoryRefetch: vi.fn(),
  sendResult: { conversationId: "c1", turnId: "t-queued", queued: true, queuePosition: 1 } as {
    conversationId: string;
    turnId: string;
    queued?: boolean;
    queuePosition?: number;
  },
  queue: { queue: [], held: false } as ChatQueue,
  engine: undefined as "claude" | "opencode" | undefined,
  commandsQueryArgs: [] as unknown[],
  runError: undefined as unknown,
  transcript: undefined as unknown,
  dockOpen: true,
  markSeen: vi.fn(),
  streamHandlers: undefined as
    | {
        onComplete?: (t: { turnId: string; text: string; toolEvents: [] }) => void;
        onWidget?: (w: { kind: "web"; url: string }) => void;
      }
    | undefined,
  conversationId: "c1",
}));

vi.mock("../ChatContext", () => ({
  useChat: () => ({
    conversationId: h.conversationId,
    dockOpen: h.dockOpen,
    ensureConversation: vi.fn(),
    setConversationId: vi.fn(),
    setMessages: h.setMessages,
    dockTarget: null,
    about: null,
    model: "sonnet",
    setModel: h.setModel,
    openFile: h.openFile,
    openFolder: vi.fn(),
    openWeb: h.openWeb,
    openPage: vi.fn(),
    openCanvas: vi.fn(),
  }),
}));
vi.mock("../../../hooks/useIsPhone", () => ({ useIsPhone: () => h.phone }));
// Reopen restore is covered by useChatSessionRestore.test.tsx.
vi.mock("./useChatSessionRestore", () => ({ useChatSessionRestore: () => undefined }));
vi.mock("./useChatStream", () => ({
  useChatStream: (_id: unknown, handlers: typeof h.streamHandlers) => {
    h.streamHandlers = handlers;
    return {
      turnId: null,
      text: "",
      toolEvents: [],
      streaming: false,
      error: null,
    };
  },
}));
vi.mock("../mutations/useMarkChatSeenMutation", () => ({
  useMarkChatSeenMutation: () => ({ mutate: h.markSeen }),
}));
vi.mock("../queries/useChatTranscriptQuery", () => ({
  getChatTranscriptRootQueryKey: () => ["chat", "transcript"],
  useChatTranscriptQuery: () => ({
    data: h.transcript,
    isSuccess: true,
    isError: false,
  }),
}));
vi.mock("../queries/useChatCommandsQuery", () => ({
  useChatCommandsQuery: (...args: unknown[]) => {
    h.commandsQueryArgs = args;
    return { data: COMMANDS };
  },
}));
vi.mock("../queries/useChatQueueQuery", () => ({
  useChatQueueQuery: () => ({ data: h.queue }),
  getChatQueueQueryKey: (id: string) => ["chat", "queue", id],
}));
vi.mock("../queries/useChatMemoryFilesQuery", () => ({
  useChatMemoryFilesQuery: () => ({ refetch: h.memoryRefetch }),
}));
vi.mock("../mutations/useSendChatMessageMutation", () => ({
  useSendChatMessageMutation: () => ({
    isPending: false,
    mutate: (
      vars: unknown,
      opts?: { onSuccess?: (res: { status: number; body: unknown }) => void },
    ) => {
      h.sendMutate(vars);
      opts?.onSuccess?.({ status: 201, body: h.sendResult });
    },
  }),
}));
vi.mock("../mutations/useRunChatCommandMutation", () => ({
  useRunChatCommandMutation: () => ({
    mutate: (
      vars: unknown,
      opts?: { onSuccess?: (res: { status: number }) => void; onError?: (e: unknown) => void },
    ) => {
      h.runMutate(vars);
      if (h.runError) opts?.onError?.(h.runError);
      else opts?.onSuccess?.({ status: 200 });
    },
  }),
}));
vi.mock("../mutations/useStopChatTurnMutation", () => ({
  useStopChatTurnMutation: () => ({ mutate: h.stopMutate }),
}));
vi.mock("../mutations/useRemoveQueuedMessageMutation", () => ({
  useRemoveQueuedMessageMutation: () => ({ mutate: h.removeMutate }),
}));
vi.mock("../mutations/useResumeChatQueueMutation", () => ({
  useResumeChatQueueMutation: () => ({ mutate: h.resumeMutate }),
}));

function wrapper({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="cs" messages={messageCatalog}>
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    </NextIntlClientProvider>
  );
}
const renderDock = () => renderHook(() => useChatDock(), { wrapper });

beforeEach(() => {
  h.messages = [];
  h.queue = { queue: [], held: false };
  h.runError = undefined;
  h.dockOpen = true;
  h.phone = false;
  h.openWeb.mockReset();
  h.conversationId = "c1";
  h.markSeen.mockReset();
  h.transcript = undefined;
  h.sendResult = { conversationId: "c1", turnId: "t-queued", queued: true, queuePosition: 1 };
  for (const fn of [
    h.setModel,
    h.openFile,
    h.sendMutate,
    h.runMutate,
    h.stopMutate,
    h.removeMutate,
    h.resumeMutate,
    h.memoryRefetch,
  ])
    fn.mockReset();
});

describe("useChatDock — slash commands", () => {
  it("runs a server command (/clear) through runChatCommand, never sendMessage, and empties the thread", () => {
    h.messages = [{ id: "m", role: "user", text: "old", at: "2026-01-01T00:00:00.000Z" }];
    const { result } = renderDock();
    act(() => void result.current.send("/clear"));
    expect(h.runMutate).toHaveBeenCalledWith({
      params: { conversationId: "c1", name: "clear" },
      body: {},
    });
    expect(h.sendMutate).not.toHaveBeenCalled();
    expect(h.messages).toEqual([]);
  });

  it("sends a passthrough command (/compact) with the text unchanged", () => {
    h.sendResult = { conversationId: "c1", turnId: "t1" };
    const { result } = renderDock();
    act(() => void result.current.send("/compact focus on api"));
    expect(h.runMutate).not.toHaveBeenCalled();
    expect(h.sendMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ conversationId: "c1", text: "/compact focus on api" }),
      }),
    );
  });

  it("/model <tier> changes the model locally with no request", () => {
    const { result } = renderDock();
    act(() => void result.current.send("/model opus"));
    expect(h.setModel).toHaveBeenCalledWith("opus");
    expect(h.sendMutate).not.toHaveBeenCalled();
    expect(h.runMutate).not.toHaveBeenCalled();
  });

  it("/model with no or an unknown tier only answers locally", () => {
    const { result } = renderDock();
    act(() => void result.current.send("/model"));
    act(() => void result.current.send("/model nope"));
    expect(h.setModel).not.toHaveBeenCalled();
    expect(h.messages.filter((m) => m.role === "assistant")).toHaveLength(2);
  });

  it("/memory lists the memory files and opens the first", async () => {
    h.memoryRefetch.mockResolvedValue({
      data: { files: [{ fileId: "f1", path: "/home/CLAUDE.md", title: "CLAUDE.md" }] },
    });
    const { result } = renderDock();
    await act(async () => void result.current.send("/memory"));
    expect(h.memoryRefetch).toHaveBeenCalled();
    expect(h.openFile).toHaveBeenCalledWith({
      fileId: "f1",
      path: "/home/CLAUDE.md",
      title: "CLAUDE.md",
    });
    expect(h.sendMutate).not.toHaveBeenCalled();
  });

  it("/memory with no files answers locally and opens nothing", async () => {
    h.memoryRefetch.mockResolvedValue({ data: { files: [] } });
    const { result } = renderDock();
    await act(async () => void result.current.send("/memory"));
    expect(h.openFile).not.toHaveBeenCalled();
    expect(h.messages.at(-1)?.role).toBe("assistant");
  });

  it("/focus flips the shared log mode locally with no request", () => {
    localStorage.removeItem(LOG_MODE_STORAGE_KEY);
    const { result } = renderDock();
    act(() => void result.current.send("/focus"));
    expect(localStorage.getItem(LOG_MODE_STORAGE_KEY)).toBe("full");
    act(() => void result.current.send("/focus"));
    expect(localStorage.getItem(LOG_MODE_STORAGE_KEY)).toBe("focus");
    expect(h.sendMutate).not.toHaveBeenCalled();
    expect(h.runMutate).not.toHaveBeenCalled();
  });

  it("/help appends a local assistant message listing the commands", () => {
    const { result } = renderDock();
    act(() => void result.current.send("/help"));
    expect(h.sendMutate).not.toHaveBeenCalled();
    const last = h.messages.at(-1);
    expect(last?.role).toBe("assistant");
    for (const c of COMMANDS) expect(last?.text).toContain(`/${c.name}`);
  });

  it("a failed /clear (409) echoes the draft and says a turn is running", () => {
    h.runError = { status: 409, body: { message: "busy" } };
    const { result } = renderDock();
    act(() => void result.current.send("/clear"));
    expect(h.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "/clear"],
      ["assistant", expect.stringMatching(/Běží tah/)],
    ]);
  });

  it("another /clear failure shows the server message", () => {
    h.runError = { status: 500, body: { message: "disk on fire" } };
    const { result } = renderDock();
    act(() => void result.current.send("/clear"));
    expect(h.messages.at(-1)?.text).toBe("disk on fire");
  });

  it("follows the conversation's engine from the transcript data", () => {
    h.transcript = {
      conversationId: "c1",
      sessionId: null,
      sessionEngine: "opencode",
      messages: [],
    };
    const { rerender } = renderDock();
    expect(h.commandsQueryArgs[0]).toBe("opencode");
    h.transcript = { conversationId: "c1", sessionId: null, sessionEngine: "claude", messages: [] };
    rerender();
    expect(h.commandsQueryArgs[0]).toBe("claude");
  });

  it("blocks a known-but-unavailable command with its reason and sends nothing", () => {
    const { result } = renderDock();
    act(() => void result.current.send("/context"));
    expect(h.sendMutate).not.toHaveBeenCalled();
    expect(h.messages[0]).toMatchObject({ role: "user", text: "/context" });
    expect(h.messages.at(-1)?.text).toContain("Only on claude");
  });

  it("sends an unknown /xyz as a normal turn", () => {
    h.sendResult = { conversationId: "c1", turnId: "t1" };
    const { result } = renderDock();
    act(() => void result.current.send("/Users/me/file explain"));
    expect(h.sendMutate).toHaveBeenCalledTimes(1);
  });
});

describe("useChatDock — queue and stop", () => {
  it("a send answered queued:true lands in `queued` and not in the thread", () => {
    const { result } = renderDock();
    act(() => void result.current.send("do this next"));
    expect(result.current.queued).toEqual([
      expect.objectContaining({ turnId: "t-queued", text: "do this next" }),
    ]);
    expect(h.messages).toEqual([]);
  });

  it("shows the server queue and held flag", () => {
    h.queue = {
      queue: [{ turnId: "q1", text: "later", at: "2026-01-01T00:00:00.000Z" }],
      held: true,
    };
    const { result } = renderDock();
    expect(result.current.queued.map((q) => q.turnId)).toEqual(["q1"]);
    expect(result.current.queueHeld).toBe(true);
  });

  it("moves a queued message into the thread once the server has started it", () => {
    const entry = { turnId: "q1", text: "later", at: "2026-01-01T00:00:00.000Z" };
    h.queue = { queue: [entry], held: false };
    const { rerender } = renderDock();
    expect(h.messages).toEqual([]);
    h.queue = { queue: [], held: false };
    rerender();
    expect(h.messages).toEqual([expect.objectContaining({ role: "user", text: "later" })]);
  });

  it("a started queued message keeps its bubble when its reply arrives (no swap, no duplicate)", () => {
    const entry = { turnId: "q1", text: "later", at: "2026-01-01T00:00:00.000Z" };
    h.queue = { queue: [entry], held: false };
    const { rerender } = renderDock();
    h.queue = { queue: [], held: false };
    rerender();
    act(() => h.streamHandlers?.onComplete?.({ turnId: "q1", text: "hotovo", toolEvents: [] }));
    expect(h.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "later"],
      ["assistant", "hotovo"],
    ]);
  });

  it("removeQueued / resumeQueue / stop call their mutations for the conversation", () => {
    const { result } = renderDock();
    act(() => result.current.removeQueued("q1"));
    act(() => result.current.resumeQueue());
    act(() => result.current.stop());
    expect(h.removeMutate).toHaveBeenCalledWith({ params: { conversationId: "c1", turnId: "q1" } });
    expect(h.resumeMutate).toHaveBeenCalledWith({ params: { conversationId: "c1" } });
    expect(h.stopMutate).toHaveBeenCalledWith({ params: { conversationId: "c1" } });
  });

  it("does not block sending while a turn runs (thinking is display only)", () => {
    h.sendResult = { conversationId: "c1", turnId: "t1" };
    const { result } = renderDock();
    act(() => void result.current.send("one"));
    act(() => void result.current.send("two"));
    expect(h.sendMutate).toHaveBeenCalledTimes(2);
  });

  it("exposes the commands for the composer", () => {
    const { result } = renderDock();
    expect(result.current.commands).toEqual(COMMANDS);
  });
});

describe("useChatDock — seen on completion", () => {
  const done = (turnId = "t1") =>
    act(() => h.streamHandlers?.onComplete?.({ turnId, text: "hotovo", toolEvents: [] }));

  it("keeps the turn's context usage on the appended assistant message", () => {
    renderDock();
    const usage = { contextTokens: 1000, contextWindow: 200000 };
    act(() =>
      (
        h.streamHandlers?.onComplete as
          | ((t: { turnId: string; text: string; toolEvents: []; usage: typeof usage }) => void)
          | undefined
      )?.({ turnId: "t9", text: "hotovo", toolEvents: [], usage }),
    );
    expect(h.messages.find((m) => m.id === "t9")?.usage).toEqual(usage);
  });

  it("marks the open conversation seen when its turn finishes while the overlay is visible", () => {
    renderDock();
    done();
    expect(h.markSeen).toHaveBeenCalledTimes(1);
    expect(h.markSeen).toHaveBeenCalledWith({ params: { conversationId: "c1" } });
  });

  it("does not mark seen while the overlay is closed", () => {
    h.dockOpen = false;
    renderDock();
    done();
    expect(h.markSeen).not.toHaveBeenCalled();
  });

  it("marks seen only for the open conversation (a stream of another one never reaches it)", () => {
    h.conversationId = "c2";
    renderDock();
    done();
    expect(h.markSeen).toHaveBeenCalledWith({ params: { conversationId: "c2" } });
    expect(h.markSeen).not.toHaveBeenCalledWith({ params: { conversationId: "c1" } });
  });
});

describe("useChatDock — live widget opens the panel", () => {
  const widget = { kind: "web", url: "https://x.io" } as const;

  it("a live widget frame opens it in the side panel", () => {
    renderDock();
    act(() => h.streamHandlers?.onWidget?.(widget));
    expect(h.openWeb).toHaveBeenCalledWith({ url: "https://x.io", title: undefined });
  });

  it("phone: no auto-open", () => {
    h.phone = true;
    renderDock();
    act(() => h.streamHandlers?.onWidget?.(widget));
    expect(h.openWeb).not.toHaveBeenCalled();
  });
});

describe("useChatDock — open subagent", () => {
  it("opens a subagent and resets to the main view in a new conversation", () => {
    const { result, rerender } = renderDock();
    expect(result.current.activeSubagent).toBeNull();
    act(() => result.current.setActiveSubagent("a1"));
    expect(result.current.activeSubagent).toBe("a1");
    h.conversationId = "c2";
    rerender();
    expect(result.current.activeSubagent).toBeNull();
  });

  it("/clear goes back to the main view", () => {
    const { result } = renderDock();
    act(() => result.current.setActiveSubagent("a1"));
    act(() => void result.current.send("/clear"));
    expect(result.current.activeSubagent).toBeNull();
  });

  it("keeps the turn's subagent logs on the appended assistant message", () => {
    renderDock();
    const subagentLogs = [{ callId: "a1", entries: [{ kind: "text" as const, text: "x" }] }];
    act(() =>
      (
        h.streamHandlers?.onComplete as
          | ((t: {
              turnId: string;
              text: string;
              toolEvents: [];
              subagentLogs: typeof subagentLogs;
            }) => void)
          | undefined
      )?.({ turnId: "t7", text: "hotovo", toolEvents: [], subagentLogs }),
    );
    expect(h.messages.find((m) => m.id === "t7")?.subagentLogs).toEqual(subagentLogs);
  });
});
