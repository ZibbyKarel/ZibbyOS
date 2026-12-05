import { useQueryClient } from "@tanstack/react-query";
import { getChatConversationsRootQueryKey } from "../queries/useChatConversationsQuery";
import { getChatSessionsQueryKey } from "../queries/useChatSessionsQuery";
import { getChatQueueQueryKey } from "../queries/useChatQueueQuery";

/**
 * Invalidate one conversation's queue and the history list and session states.
 * Shared by the queue / stop mutations.
 */
export function useInvalidateChatQueue() {
  const queryClient = useQueryClient();
  return (conversationId: string) => {
    void queryClient.invalidateQueries({ queryKey: getChatQueueQueryKey(conversationId) });
    void queryClient.invalidateQueries({ queryKey: getChatConversationsRootQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getChatSessionsQueryKey() });
  };
}
