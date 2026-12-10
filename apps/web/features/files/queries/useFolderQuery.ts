import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Prefix of every folder listing's cache key — invalidate it after a file operation. */
export function getFolderQueryKeyPrefix() {
  return ["files", "folder"] as const;
}

/** Cache key for one folder listing (`null` = the browse root, the home dir). */
export function getFolderQueryKey(path: string | null) {
  return [...getFolderQueryKeyPrefix(), path] as const;
}

/**
 * One folder's visible entries (`GET /api/folders?path=`) for the chat folder panel. A refused
 * or missing folder (403 / 404) is a query error — no retry, it won't change on its own.
 */
export function useFolderQuery(path: string | null) {
  return apiClient.files.listFolder.useQuery({
    queryKey: getFolderQueryKey(path),
    queryData: { query: path ? { path } : {} },
    retry: false,
    // A folder changes under ZIBBY's hands — refetch whenever it is shown again.
    staleTime: 0,
    select: selectApiResponseBody,
  });
}
