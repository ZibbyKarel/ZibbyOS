import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getDownloadAccountsQueryKey } from "../queries/keys";

/** Forget a provider account. */
export function useRemoveDownloadAccountMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadAccounts.removeCredentials.useMutation({
    // The panel shows the problem itself.
    meta: { inlineError: true },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: getDownloadAccountsQueryKey() }),
  });
}
