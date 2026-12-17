import type { QueryClient } from "@tanstack/react-query";
import { getApprovalsQueryKey } from "../../approvals/queries/keys";
import { getDownloadsRootKey } from "../queries/keys";

/** A change to a download can also settle its proposal's approval, so both refetch. */
export function invalidateDownloads(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: getDownloadsRootKey() });
  void queryClient.invalidateQueries({ queryKey: getApprovalsQueryKey() });
}
