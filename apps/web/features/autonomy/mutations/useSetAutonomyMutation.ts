import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getAutonomyQueryKey } from "../queries/useAutonomyQuery";

/** Switch autonomy (`PUT`); ON needs the operator token (sent globally by `apiClient`). */
export function useSetAutonomyMutation() {
  const qc = useQueryClient();
  return apiClient.autonomy.setAutonomy.useMutation({
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: getAutonomyQueryKey() });
    },
  });
}
