import { apiClient } from "../../../state/api";
import { useInvalidateChatQueue } from "./useInvalidateChatQueue";

/**
 * POST /api/chat/conversations/:conversationId/stop — stops the running turn (the queue is then held).
 * Call: `.mutate({ params: { conversationId } })`. Refreshes the queue and the history list on success.
 */
export function useStopChatTurnMutation() {
  const invalidate = useInvalidateChatQueue();
  return apiClient.chat.stopTurn.useMutation({
    onSuccess: (_data, variables) => invalidate(variables.params.conversationId),
  });
}
