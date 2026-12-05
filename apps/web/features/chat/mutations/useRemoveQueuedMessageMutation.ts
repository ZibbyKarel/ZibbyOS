import { apiClient } from "../../../state/api";
import { useInvalidateChatQueue } from "./useInvalidateChatQueue";

/**
 * DELETE /api/chat/conversations/:conversationId/queue/:turnId — drops a queued message.
 * Call: `.mutate({ params: { conversationId, turnId } })`. Refreshes the queue and the history list on success.
 */
export function useRemoveQueuedMessageMutation() {
  const invalidate = useInvalidateChatQueue();
  return apiClient.chat.removeQueuedMessage.useMutation({
    onSuccess: (_data, variables) => invalidate(variables.params.conversationId),
  });
}
