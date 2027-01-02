import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { useRunEventsConnected } from "../../runs/runEvents";
import { blackboardRootKey } from "./keys";

/** Fallback poll used only while the SSE channel is down. */
const POLL_MS = 15_000;

export function getBlackboardRecordsQueryKey(projectId?: string) {
  return [...blackboardRootKey, "records", projectId ?? null] as const;
}

/** The records and counts of one project, or of everything. */
export function useBlackboardRecordsQuery(projectId?: string) {
  const streamConnected = useRunEventsConnected();
  return apiClient.blackboard.listBlackboardRecords.useQuery({
    queryKey: getBlackboardRecordsQueryKey(projectId),
    queryData: { query: projectId ? { projectId } : {} },
    select: selectApiResponseBody,
    refetchInterval: streamConnected ? false : POLL_MS,
  });
}
