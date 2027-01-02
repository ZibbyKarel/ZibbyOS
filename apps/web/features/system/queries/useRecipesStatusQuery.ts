import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

export function getRecipesStatusQueryKey() {
  return ["recipes-status"] as const;
}

/** Local state of the recipes checkout (`GET /api/system/recipes-status`); background syncs change it. */
export function useRecipesStatusQuery() {
  return apiClient.recipesSync.status.useQuery({
    queryKey: getRecipesStatusQueryKey(),
    refetchInterval: 60_000,
    select: selectApiResponseBody,
  });
}
