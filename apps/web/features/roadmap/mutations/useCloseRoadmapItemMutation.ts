import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getInboxItemsQueryKey } from "../../inbox/queries";
import { getRoadmapItemsQueryKey } from "../queries/useRoadmapItemsQuery";

/**
 * Close a ticket without doing it (won't do, or a duplicate). `POST
 * /api/projects/:projectId/roadmap/items/:itemId/close`. A closed tracker issue
 * leaves the Inbox, so its list is invalidated too.
 */
export function useCloseRoadmapItemMutation(projectId: string) {
  const qc = useQueryClient();
  return apiClient.roadmap.closeRoadmapItem.useMutation({
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: getRoadmapItemsQueryKey(projectId) });
      void qc.invalidateQueries({ queryKey: getInboxItemsQueryKey() });
    },
  });
}
