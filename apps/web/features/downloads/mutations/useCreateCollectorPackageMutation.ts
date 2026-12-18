import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Group collected links into a package (`POST /api/downloads/collector/packages`). */
export function useCreateCollectorPackageMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloadCollector.createCollectorPackage.useMutation({
    // The collector shows the problem next to its toolbar.
    meta: { inlineError: true },
    onSettled: () => invalidateDownloads(queryClient),
  });
}
