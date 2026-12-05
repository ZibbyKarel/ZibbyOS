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
 * Polls (and refetches immediately when `enabled` turns true) only while enabled.
 * The server is authoritative for `running`; the history list merges this by `conversationId`.
 */
export function useChatSessionsQuery(enabled = true) {
  return apiClient.chat.listSessionStates.useQuery({
    queryKey: getChatSessionsQueryKey(),
    queryData: {},
    enabled,
    // Never fresh: the app-wide staleTime (30 s) would otherwise skip the refetch when the overlay opens.
    staleTime: 0,
    refetchInterval: enabled ? CHAT_SESSIONS_REFETCH_MS : false,
    select: selectApiResponseBody,
  });
}
