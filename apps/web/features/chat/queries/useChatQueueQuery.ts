import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for one conversation's message queue. */
export function getChatQueueQueryKey(conversationId: string) {
  return ["chat", "queue", conversationId] as const;
}

/** The messages queued behind the running turn, and whether the queue is held (`GET .../queue`). */
export function useChatQueueQuery(conversationId: string | null) {
  return apiClient.chat.getQueue.useQuery({
    queryKey: getChatQueueQueryKey(conversationId ?? ""),
    queryData: { params: { conversationId: conversationId ?? "" } },
    enabled: Boolean(conversationId),
    retry: false,
    select: selectApiResponseBody,
  });
}
