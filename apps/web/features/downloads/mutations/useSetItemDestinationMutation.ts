import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { invalidateDownloads } from "./invalidateDownloads";

/** Change a download's folder; a started or finished file is copied there. */
export function useSetItemDestinationMutation() {
  const queryClient = useQueryClient();
  return apiClient.downloads.setItemDestination.useMutation({
    // The caller shows the problem next to its button.
    meta: { inlineError: true },
    // Also on an error: a 409 means the card shows a state that is no longer true.
    onSettled: () => invalidateDownloads(queryClient),
  });
}
