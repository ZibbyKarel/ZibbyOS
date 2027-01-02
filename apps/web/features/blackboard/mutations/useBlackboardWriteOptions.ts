import { useQueryClient } from "@tanstack/react-query";
import { blackboardRootKey } from "../queries/keys";

/**
 * Shared by the operator's writes: errors render inline, and the board is refetched after a
 * failure too (a 409 means the record changed under the operator).
 */
export function useBlackboardWriteOptions() {
  const queryClient = useQueryClient();
  return {
    meta: { inlineError: true },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: blackboardRootKey });
    },
  };
}
