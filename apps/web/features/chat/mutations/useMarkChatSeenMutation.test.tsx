import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { getChatConversationsRootQueryKey } from "../queries/useChatConversationsQuery";
import { getChatSessionsQueryKey } from "../queries/useChatSessionsQuery";
import { useMarkChatSeenMutation } from "./useMarkChatSeenMutation";

let options: { onSuccess?: () => void } = {};
vi.mock("../../../state/api", () => ({
  apiClient: {
    chat: {
      markSeen: {
        useMutation: (o: typeof options) => {
          options = o;
          return {};
        },
      },
    },
  },
}));

describe("useMarkChatSeenMutation", () => {
  it("invalidates the session states and the history list on success", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useMarkChatSeenMutation(), { wrapper });
    options.onSuccess?.();
    expect(spy).toHaveBeenCalledWith({ queryKey: getChatSessionsQueryKey() });
    expect(spy).toHaveBeenCalledWith({ queryKey: getChatConversationsRootQueryKey() });
  });
});
