import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";
import { useRunEventsConnected } from "../../runs/runEvents";
import { blackboardRootKey } from "./keys";

const POLL_MS = 15_000;

export function getBlackboardThreadQueryKey(id: string) {
  return [...blackboardRootKey, "thread", id] as const;
}

/** One thread: root, answers and reads. */
export function useBlackboardThreadQuery(id: string) {
  const streamConnected = useRunEventsConnected();
  return apiClient.blackboard.getBlackboardThread.useQuery({
    queryKey: getBlackboardThreadQueryKey(id),
    queryData: { params: { id } },
    select: selectApiResponseBody,
    refetchInterval: streamConnected ? false : POLL_MS,
  });
}
