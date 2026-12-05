import { apiClient } from "../../../state/api";
import { useInvalidateChatConversations } from "./useInvalidateChatConversations";

/**
 * POST /api/chat/conversations/:conversationId/commands/:name — runs a `server` slash command
 * (`/clear`). Call: `.mutate({ params: { conversationId, name }, body: { args? } })`.
 * Refreshes the history list and the cached transcripts on success.
 */
export function useRunChatCommandMutation() {
  const invalidate = useInvalidateChatConversations({ transcript: true });
  return apiClient.chat.runChatCommand.useMutation({ onSuccess: invalidate });
}
