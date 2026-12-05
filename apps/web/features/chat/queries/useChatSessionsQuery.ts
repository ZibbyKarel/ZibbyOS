import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Poll interval of the work-session states (ms). */
export const CHAT_SESSIONS_REFETCH_MS = 3000;

/** Cache key for the work-session states. */
export function getChatSessionsQueryKey() {
  return ["chat", "sessions"] as const;
}

/**
 * Status of every chat work session (`GET /api/chat/sessions`), polled every 3 s.
 * The server is authoritative for `running`; the history list merges this by `conversationId`.
 */
export function useChatSessionsQuery() {
  return apiClient.chat.listSessionStates.useQuery({
    queryKey: getChatSessionsQueryKey(),
    queryData: {},
    refetchInterval: CHAT_SESSIONS_REFETCH_MS,
    select: selectApiResponseBody,
  });
}
