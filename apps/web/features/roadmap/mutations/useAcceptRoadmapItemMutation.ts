import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateRoadmapViews } from "../queries/invalidateRoadmapViews";
import { getRoadmapItemsQueryKey } from "../queries/useRoadmapItemsQuery";

/** Accept a ticket an agent filed (`triage` to `todo`). `POST
 * /api/projects/:projectId/roadmap/items/:itemId/accept`. Rejecting is a close. */
export function useAcceptRoadmapItemMutation(projectId: string) {
  const qc = useQueryClient();
  return apiClient.roadmap.acceptRoadmapItem.useMutation({
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: getRoadmapItemsQueryKey(projectId) });
      invalidateRoadmapViews(qc);
    },
  });
}
