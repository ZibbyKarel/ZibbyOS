import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for one PR's conversation comments. */
export function getInboxPrConversationQueryKey(projectId: string, number: number) {
  return ["inbox", "pr-conversation", projectId, number] as const;
}

/**
 * The conversation comments of a PR (`GET /api/inbox/prs/:projectId/:number/conversation`).
 * Disabled until a PR is selected.
 */
export function useInboxPrConversationQuery(projectId?: string, number?: number) {
  return apiClient.inbox.getInboxPrConversation.useQuery({
    queryKey: getInboxPrConversationQueryKey(projectId ?? "", number ?? 0),
    queryData: { params: { projectId: projectId ?? "", number: number ?? 0 } },
    select: selectApiResponseBody,
    enabled: Boolean(projectId && number),
    staleTime: 30_000,
  });
}
