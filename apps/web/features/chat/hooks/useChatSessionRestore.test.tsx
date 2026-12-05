import { renderHook, waitFor } from "@testing-library/react";
import type { ChatTranscript } from "@zibby/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatSessionRestore } from "./useChatSessionRestore";

const h = vi.hoisted(() => ({
  conversationId: null as string | null,
  setConversationId: vi.fn(),
  setMessages: vi.fn(),
  markSeen: vi.fn(),
  getTranscript: vi.fn(),
}));

vi.mock("../ChatContext", () => ({
  useChat: () => ({
    conversationId: h.conversationId,
    setConversationId: h.setConversationId,
    setMessages: h.setMessages,
  }),
}));
vi.mock("../mutations/useMarkChatSeenMutation", () => ({
  useMarkChatSeenMutation: () => ({ mutateAsync: h.markSeen }),
}));
vi.mock("../../../state/api", () => ({
  apiClient: { chat: { getTranscript: { query: (a: unknown) => h.getTranscript(a) } } },
}));

const transcript = (id: string, text: string): ChatTranscript => ({
  conversationId: id,
  sessionId: null,
  sessionEngine: "claude",
  messages: [{ id: `${id}-m`, role: "user", text, at: "2026-12-05T10:00:00.000Z" }],
});

beforeEach(() => {
  h.conversationId = null;
  for (const fn of [h.setConversationId, h.setMessages, h.markSeen, h.getTranscript])
    fn.mockReset();
  h.markSeen.mockResolvedValue({ status: 200, body: {} });
});

describe("useChatSessionRestore", () => {
  it("adopts the server's active conversation when nothing is stored, and marks it seen once", () => {
    const active = transcript("srv", "ahoj");
    const { rerender } = renderHook(() => useChatSessionRestore(active));
    rerender();
    expect(h.setConversationId).toHaveBeenCalledWith("srv");
    expect(h.setMessages).toHaveBeenCalledWith(active.messages);
    expect(h.markSeen).toHaveBeenCalledTimes(1);
    expect(h.markSeen).toHaveBeenCalledWith({ params: { conversationId: "srv" } });
  });

  it("the stored id wins when it still exists on the server", async () => {
    h.conversationId = "stored";
    h.getTranscript.mockResolvedValue({ status: 200, body: transcript("stored", "moje") });
    renderHook(() => useChatSessionRestore(transcript("srv", "ahoj")));
    await waitFor(() => expect(h.setConversationId).toHaveBeenCalledWith("stored"));
    expect(h.getTranscript).toHaveBeenCalledWith({ query: { conversationId: "stored" } });
    expect(h.setConversationId).not.toHaveBeenCalledWith("srv");
    expect(h.markSeen).toHaveBeenCalledTimes(1);
    expect(h.markSeen).toHaveBeenCalledWith({ params: { conversationId: "stored" } });
  });

  it("falls back to the server's active conversation when the stored one is gone", async () => {
    h.conversationId = "gone";
    h.markSeen.mockImplementation(async ({ params }: { params: { conversationId: string } }) =>
      params.conversationId === "gone" ? { status: 404, body: {} } : { status: 200, body: {} },
    );
    renderHook(() => useChatSessionRestore(transcript("srv", "ahoj")));
    await waitFor(() => expect(h.setConversationId).toHaveBeenCalledWith("srv"));
    expect(h.markSeen).toHaveBeenCalledWith({ params: { conversationId: "srv" } });
  });

  it("does nothing until the transcript is there and restores only once", () => {
    const { rerender } = renderHook(({ t }) => useChatSessionRestore(t), {
      initialProps: { t: undefined as ChatTranscript | undefined },
    });
    expect(h.markSeen).not.toHaveBeenCalled();
    rerender({ t: transcript("srv", "a") });
    rerender({ t: transcript("srv", "b") });
    expect(h.setConversationId).toHaveBeenCalledTimes(1);
    expect(h.markSeen).toHaveBeenCalledTimes(1);
  });
});
