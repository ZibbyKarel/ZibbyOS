import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getDownloadAccountsQueryKey } from "../queries/keys";

/** Log in once with the stored credentials. */
export function useTestDownloadAccountMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadAccounts.testLogin.useMutation({
    // The panel shows the problem itself.
    meta: { inlineError: true },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: getDownloadAccountsQueryKey() }),
  });
}
