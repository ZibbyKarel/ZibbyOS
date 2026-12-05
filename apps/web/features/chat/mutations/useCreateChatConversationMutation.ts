import { apiClient } from "../../../state/api";
import { useInvalidateChatConversations } from "./useInvalidateChatConversations";

/**
 * POST /api/chat/conversations: body { conversationId }; 200 -> ChatConversationSummary.
 * Persists an empty "New chat" so it is listed at once. Refreshes the history list on success.
 */
export function useCreateChatConversationMutation() {
  const invalidate = useInvalidateChatConversations({ transcript: false });
  return apiClient.chat.createConversation.useMutation({ onSuccess: invalidate });
}
