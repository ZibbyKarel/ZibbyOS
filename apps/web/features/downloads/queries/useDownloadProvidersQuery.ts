import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { getDownloadProvidersQueryKey } from "./keys";

export { getDownloadProvidersQueryKey };

/** Providers with their names and parallel limits (`GET /api/downloads/providers`). */
export function useDownloadProvidersQuery() {
  return apiClient.downloads.listProviders.useQuery({
    queryKey: getDownloadProvidersQueryKey(),
    staleTime: 5 * 60_000,
    select: selectApiResponseBody,
  });
}
