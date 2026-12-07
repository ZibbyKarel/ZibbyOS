import { useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../../../state/api";

/**
 * Pair this browser (`POST /api/instance-auth/session`, token in the header): the API sets the
 * HttpOnly cookie, then every query refetches with it. The Unlock screen renders its own error,
 * so no global toast.
 */
export function useCreateInstanceSessionMutation() {
  const queryClient = useQueryClient();
  return apiClient.instanceAuth.createInstanceSession.useMutation({
    meta: { inlineError: true },
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
  });
}
