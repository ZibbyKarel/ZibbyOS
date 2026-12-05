import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { getChatConversationsRootQueryKey } from "../queries/useChatConversationsQuery";
import { getChatQueueQueryKey } from "../queries/useChatQueueQuery";
import { useResumeChatQueueMutation } from "./useResumeChatQueueMutation";

let options: { onSuccess?: (data: unknown, variables: unknown) => void } = {};
vi.mock("../../../state/api", () => ({
  apiClient: {
    chat: {
      resumeQueue: {
        useMutation: (o: typeof options) => {
          options = o;
          return {};
        },
      },
    },
  },
}));

describe("useResumeChatQueueMutation", () => {
  it("invalidates the conversation's queue and the history list on success", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useResumeChatQueueMutation(), { wrapper });
    options.onSuccess?.({}, { params: { conversationId: "c1", turnId: "t1" } });
    expect(spy).toHaveBeenCalledWith({ queryKey: getChatQueueQueryKey("c1") });
    expect(spy).toHaveBeenCalledWith({ queryKey: getChatConversationsRootQueryKey() });
  });
});
