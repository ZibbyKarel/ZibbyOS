import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateAfterDecision } from "../../approvals/mutations/invalidateAfterDecision";

/** Approve a download-batch proposal with the chosen files and folder. */
export function useApproveDownloadBatchMutation() {
  const queryClient = useQueryClient();
  return apiClient.approvals.approveApproval.useMutation({
    // The form shows the problem itself.
    meta: { inlineError: true },
    onSuccess: () => invalidateAfterDecision(queryClient),
  });
}
