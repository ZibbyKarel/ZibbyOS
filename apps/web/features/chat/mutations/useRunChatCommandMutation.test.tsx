import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { getChatConversationsRootQueryKey } from "../queries/useChatConversationsQuery";
import { getChatTranscriptRootQueryKey } from "../queries/useChatTranscriptQuery";
import { useRunChatCommandMutation } from "./useRunChatCommandMutation";

let options: { onSuccess?: () => void } = {};
vi.mock("../../../state/api", () => ({
  apiClient: {
    chat: {
      runChatCommand: {
        useMutation: (o: typeof options) => {
          options = o;
          return {};
        },
      },
    },
  },
}));

describe("useRunChatCommandMutation", () => {
  it("invalidates the history list and the transcripts on success", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    renderHook(() => useRunChatCommandMutation(), { wrapper });
    options.onSuccess?.();
    expect(spy).toHaveBeenCalledWith({ queryKey: getChatConversationsRootQueryKey() });
    expect(spy).toHaveBeenCalledWith({ queryKey: getChatTranscriptRootQueryKey() });
  });
});
