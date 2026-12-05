import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getChatConversationsRootQueryKey } from "../queries/useChatConversationsQuery";
import { getChatSessionsQueryKey } from "../queries/useChatSessionsQuery";

/**
 * POST /api/chat/conversations/:conversationId/seen — marks the session's last turn seen and
 * makes it the server's active session. Call: `.mutate({ params: { conversationId } })`.
 * Refreshes the session states and the history list on success.
 */
export function useMarkChatSeenMutation() {
  const queryClient = useQueryClient();
  return apiClient.chat.markSeen.useMutation({
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: getChatSessionsQueryKey() });
      void queryClient.invalidateQueries({ queryKey: getChatConversationsRootQueryKey() });
    },
  });
}
