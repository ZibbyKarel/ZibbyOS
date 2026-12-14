import type { GlobalGateRule } from "@zibby/contracts";
import { apiClient } from "../../../state/api";

/** Cache key of the gate-rule overview. */
export function getGateRulesQueryKey() {
  return ["gate-rules"] as const;
}

/**
 * The computed gate rules (`GET /api/gate-rules`, read-only) backing the gates overview. Returns the TanStack query result directly;
 * `select` unwraps the `{ rules }` envelope so `data` is the ordered `GlobalGateRule[]`.
 */
export function useGateRulesQuery() {
  return apiClient.gateRules.listGateRules.useQuery({
    queryKey: getGateRulesQueryKey(),
    select: (response: { body: { rules: GlobalGateRule[] } }) => response.body.rules,
  });
}
