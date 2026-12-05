import { apiClient } from "../../../state/api";
import { useInvalidateChatQueue } from "./useInvalidateChatQueue";

/**
 * POST /api/chat/conversations/:conversationId/queue/resume — releases a held queue.
 * Call: `.mutate({ params: { conversationId } })`. Refreshes the queue and the history list on success.
 */
export function useResumeChatQueueMutation() {
  const invalidate = useInvalidateChatQueue();
  return apiClient.chat.resumeQueue.useMutation({
    onSuccess: (_data, variables) => invalidate(variables.params.conversationId),
  });
}
