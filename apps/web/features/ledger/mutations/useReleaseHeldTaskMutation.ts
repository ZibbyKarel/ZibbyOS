import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getApprovalsQueryKey } from "../../approvals/queries/keys";
import { getBudgetQueryKey } from "../../projects/queries/keys";
import { allTaskRunsKey } from "../../runs/queries/keys";

/**
 * Release ONE budget-held task (`POST /api/budget/held/:taskId/release`, operator token):
 * its spend-past-cap approval is approved so it starts once past the cap. Refreshes the
 * runs feed (the held list), the budget readout and the approvals.
 */
export function useReleaseHeldTaskMutation() {
  const queryClient = useQueryClient();
  return apiClient.budget.releaseHeldTask.useMutation({
    onSuccess: () => {
      for (const queryKey of [allTaskRunsKey, getBudgetQueryKey(), getApprovalsQueryKey()]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}
