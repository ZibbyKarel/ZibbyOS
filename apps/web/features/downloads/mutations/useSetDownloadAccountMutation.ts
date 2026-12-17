import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { getDownloadAccountsQueryKey } from "../queries/keys";

/** Log in and store a provider account. The variables hold a password: see `gcTime`. */
export function useSetDownloadAccountMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadAccounts.setCredentials.useMutation({
    // The panel shows the problem itself.
    meta: { inlineError: true },
    // The variables are credentials: drop them as soon as nothing observes the call.
    gcTime: 0,
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: getDownloadAccountsQueryKey() }),
  });
}
