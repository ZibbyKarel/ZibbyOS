import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Every single-item key starts with this, so a mutation can refresh them all. */
export const ROADMAP_ITEM_ROOT_KEY = ["roadmap", "item"] as const;

/** Shared cache key for one stored roadmap item. */
export function getRoadmapItemQueryKey(projectId: string, itemId: string) {
  return [...ROADMAP_ITEM_ROOT_KEY, projectId, itemId] as const;
}

const isNotFound = (error: unknown) =>
  typeof error === "object" && error !== null && "status" in error && error.status === 404;

/** One stored item (`GET /api/projects/:projectId/roadmap/items/:itemId`). A 404 is an
 * answer, not a failure worth retrying. */
export function useRoadmapItemQuery(projectId: string, itemId: string, enabled: boolean) {
  return apiClient.roadmap.getRoadmapItem.useQuery({
    queryKey: getRoadmapItemQueryKey(projectId, itemId),
    queryData: { params: { projectId, itemId } },
    select: selectApiResponseBody,
    retry: (failures, error) => !isNotFound(error) && failures < 3,
    enabled,
  });
}
