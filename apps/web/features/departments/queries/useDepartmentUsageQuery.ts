import { apiClient } from "../../../state/api";
import { selectApiResponseBody } from "../../../state/selectApiResponseBody";

/** Cache key for what a department's agents and workflows reference. */
export function getDepartmentUsageQueryKey(id: string) {
  return ["departments", id, "usage"] as const;
}

/**
 * Reads `GET /api/departments/:id/usage`: the skills, MCP servers and automations the
 * department's agents and workflows reference, with who uses each. Read-only; `select`
 * unwraps the ts-rest envelope so `data` is the `DepartmentUsage` body.
 */
export function useDepartmentUsageQuery(id: string) {
  return apiClient.registries.getDepartmentUsage.useQuery({
    queryKey: getDepartmentUsageQueryKey(id),
    queryData: { params: { id } },
    select: selectApiResponseBody,
  });
}
