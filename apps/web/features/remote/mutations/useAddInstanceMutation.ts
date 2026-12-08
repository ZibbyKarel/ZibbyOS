import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getDesktopInstances } from "../../../state/desktopTarget";
import { getDesktopInstancesQueryKey } from "../queries/useDesktopInstancesQuery";

/**
 * Hands a URL + instance token to Electron main, which verifies it against the instance's
 * `/api/machine/identity` and stores the token encrypted. `gcTime: 0` so the variables (the
 * token) never outlive the dialog in the mutation cache.
 */
export function useAddInstanceMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ apiUrl, token }: { apiUrl: string; token: string }) => {
      const bridge = getDesktopInstances();
      if (!bridge) throw new Error("no desktop bridge");
      return bridge.add(apiUrl, token);
    },
    gcTime: 0,
    onSuccess: (result) => {
      if (result.ok) void qc.invalidateQueries({ queryKey: getDesktopInstancesQueryKey() });
    },
  });
}
