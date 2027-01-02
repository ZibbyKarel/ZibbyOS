import { apiClient } from "../../../state/api";
import { useBlackboardWriteOptions } from "./useBlackboardWriteOptions";

/** Pin a record; the nightly reflection saves it to the brain. */
export function usePromoteBlackboardMutation() {
  return apiClient.blackboard.promoteBlackboardRecord.useMutation(useBlackboardWriteOptions());
}
