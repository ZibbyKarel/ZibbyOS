import { apiClient } from "../../../state/api";
import { useBlackboardWriteOptions } from "./useBlackboardWriteOptions";

/** Close a thread as the operator. */
export function useResolveBlackboardMutation() {
  return apiClient.blackboard.resolveBlackboardRecord.useMutation(useBlackboardWriteOptions());
}
