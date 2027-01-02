import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getRecipesStatusQueryKey } from "../queries/useRecipesStatusQuery";

/** Sync the recipes repo (`POST /api/system/recipes-sync`); pulled changes refetch everything (agents, skills, workflows…). */
export function useSyncRecipesMutation() {
  const queryClient = useQueryClient();
  return apiClient.recipesSync.sync.useMutation({
    onSuccess: ({ body }) => {
      if (body.status === "updated" || body.status === "pushed")
        void queryClient.invalidateQueries();
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: getRecipesStatusQueryKey() });
    },
  });
}
