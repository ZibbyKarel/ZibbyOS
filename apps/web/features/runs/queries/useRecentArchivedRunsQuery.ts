import type { ArchivePage } from "@zibby/contracts";
import { apiClient } from "../../../state/api";

/** Cache key for the dock's "Hotové" list. Lives under `["taskRuns"]` so the shared
 * root invalidation refreshes it too; the SSE terminal hook invalidates it by this key
 * (without the flag — a prefix, so it hits both variants). */
export function getRecentArchivedRunsQueryKey(limit: number, excludeAutomations = false) {
  return excludeAutomations
    ? (["taskRuns", "archive", "recent", limit, "no-automations"] as const)
    : (["taskRuns", "archive", "recent", limit] as const);
}

/** The newest `limit` archived runs (done, error, interrupted, parked) — newest first.
 * `excludeAutomations` (todo-12) drops automation-fired runs server-side. */
export function useRecentArchivedRunsQuery(
  limit: number,
  { excludeAutomations = false }: { excludeAutomations?: boolean } = {},
) {
  return apiClient.taskRuns.listArchivedTaskRuns.useQuery({
    queryKey: getRecentArchivedRunsQueryKey(limit, excludeAutomations),
    queryData: { query: { limit, ...(excludeAutomations ? { automations: "exclude" } : {}) } },
    select: (res: { status: 200; body: ArchivePage }) => res.body.items,
  });
}
