import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";

/** Pull the recipes repo (`POST /api/system/recipes-sync`); an actual update refetches everything (agents, skills, workflows…). */
export function useSyncRecipesMutation() {
  const queryClient = useQueryClient();
  return apiClient.recipesSync.sync.useMutation({
    onSuccess: (response) => {
      if (response.body.status === "updated") void queryClient.invalidateQueries();
    },
  });
}
