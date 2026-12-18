import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Rename a package or change its destination (`PATCH /api/downloads/collector/packages/:id`). */
export function usePatchCollectorPackageMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.patchCollectorPackage.useMutation({
    // The collector shows the problem next to its toolbar.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
