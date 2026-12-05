import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for the CLAUDE.md memory files (per project). */
export function getChatMemoryFilesQueryKey(projectId?: string) {
  return ["chat", "memory-files", projectId ?? null] as const;
}

/**
 * The user and project `CLAUDE.md` files that exist (`GET /api/chat/memory-files`). Disabled:
 * `/memory` reads it on demand with `refetch()` so the list is never stale and costs nothing idle.
 */
export function useChatMemoryFilesQuery(projectId?: string) {
  return apiClient.chat.listMemoryFiles.useQuery({
    queryKey: getChatMemoryFilesQueryKey(projectId),
    queryData: { query: projectId ? { projectId } : {} },
    enabled: false,
    retry: false,
    select: selectApiResponseBody,
  });
}
