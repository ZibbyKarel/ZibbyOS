import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for THIS instance's identity. Exported so the config mutation can invalidate it. */
export function getMachineIdentityQueryKey() {
  return ["machine-identity"] as const;
}

/**
 * THIS instance's identity from `GET /api/machine/identity` (todo-38): the persistent
 * id, the operator-given name (`null` until named) and the hostname for the prefill.
 */
export function useMachineIdentityQuery() {
  return apiClient.machine.getMachineIdentity.useQuery({
    queryKey: getMachineIdentityQueryKey(),
    select: selectApiResponseBody,
  });
}
