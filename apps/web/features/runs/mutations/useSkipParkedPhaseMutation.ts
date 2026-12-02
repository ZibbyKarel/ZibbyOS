import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";
import { taskRunsRootKey } from "../queries/keys";

/**
 * Skip a parked run's phase via `POST /api/tasks/runs/:runId/skip-parked`: the run
 * continues at the next phase as if the parked one had passed. Refreshes the feed.
 */
export function useSkipParkedPhaseMutation() {
  const qc = useQueryClient();
  return apiClient.taskRuns.skipParkedPhaseTaskRun.useMutation({
    onSuccess: () => qc.invalidateQueries({ queryKey: taskRunsRootKey }),
  });
}
