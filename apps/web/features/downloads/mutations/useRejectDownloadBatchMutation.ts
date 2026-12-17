import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateAfterDecision } from "../../approvals/mutations/invalidateAfterDecision";

/** Reject a download-batch proposal. */
export function useRejectDownloadBatchMutation() {
  const queryClient = useQueryClient();
  return apiClient.approvals.rejectApproval.useMutation({
    // The form shows the problem itself.
    meta: { inlineError: true },
    onSuccess: () => invalidateAfterDecision(queryClient),
  });
}
