import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getInboxPrsQueryKey } from "../queries/useInboxPrsQuery";

/**
 * "Update stack" (`POST /api/inbox/prs/update-stack`): starts a `pr-stack-update` task that
 * rebases the whole PR/MR stack with `gh stack` / `glab stack`; the agent's push waits on the
 * force-push gate. Invalidates the PR list.
 */
export function useUpdateInboxPrStackMutation() {
  const qc = useQueryClient();
  return apiClient.inbox.updateInboxPrStack.useMutation({
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: getInboxPrsQueryKey() });
    },
  });
}
