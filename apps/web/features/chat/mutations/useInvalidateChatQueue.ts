import { useQueryClient } from "@tanstack/react-query";
import { getChatConversationsRootQueryKey } from "../queries/useChatConversationsQuery";
import { getChatQueueQueryKey } from "../queries/useChatQueueQuery";

/**
 * Invalidate one conversation's queue and the history list (which shows its queued count).
 * Shared by the queue / stop mutations.
 */
export function useInvalidateChatQueue() {
  const queryClient = useQueryClient();
  return (conversationId: string) => {
    void queryClient.invalidateQueries({ queryKey: getChatQueueQueryKey(conversationId) });
    void queryClient.invalidateQueries({ queryKey: getChatConversationsRootQueryKey() });
  };
}
