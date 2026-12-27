import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getInboxItemsQueryKey } from "../../inbox/queries";
import { getRoadmapItemsQueryKey } from "../queries/useRoadmapItemsQuery";

/** Return a closed or archived ticket to `todo`. `POST .../items/:itemId/reopen`. */
export function useReopenRoadmapItemMutation(projectId: string) {
  const qc = useQueryClient();
  return apiClient.roadmap.reopenRoadmapItem.useMutation({
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: getRoadmapItemsQueryKey(projectId) });
      void qc.invalidateQueries({ queryKey: getInboxItemsQueryKey() });
    },
  });
}
