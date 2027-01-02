import { apiClient } from "../../../state/api";
import { useBlackboardWriteOptions } from "./useBlackboardWriteOptions";

/** Answer a question or a need as the operator. */
export function useReplyBlackboardMutation() {
  return apiClient.blackboard.replyToBlackboardThread.useMutation(useBlackboardWriteOptions());
}
