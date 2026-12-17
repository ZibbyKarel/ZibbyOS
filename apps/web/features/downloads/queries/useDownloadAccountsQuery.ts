import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { getDownloadAccountsQueryKey } from "./keys";

export { getDownloadAccountsQueryKey };

/** Account changes have no SSE event (a login can expire while a download runs), so poll. */
const ACCOUNTS_POLL_MS = 15_000;

/** Account status per provider (`GET /api/downloads/accounts`); never holds credentials. */
export function useDownloadAccountsQuery() {
  return apiClient.downloadAccounts.listAccounts.useQuery({
    queryKey: getDownloadAccountsQueryKey(),
    refetchInterval: ACCOUNTS_POLL_MS,
    staleTime: 0,
    select: selectApiResponseBody,
  });
}
