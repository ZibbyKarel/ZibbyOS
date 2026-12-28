import type { BoardColumn, NeedsYou, RoadmapItem, TaskRunStatus } from "@zibby/contracts";
import type { PhaseRole } from "./phase-role";

/** Run states in which a `running` ticket is stuck until the operator acts. */
const STUCK: ReadonlySet<TaskRunStatus> = new Set([
  "awaiting-approval",
  "parked",
  "paused",
  "held",
  "error",
  "interrupted",
]);

export interface BoardColumnInput {
  item: RoadmapItem;
  runStatus?: TaskRunStatus;
  role: PhaseRole;
  routingPending: boolean;
}

/**
 * Where a ticket sits on the board, or `null` for "not on it". One `if` per row of the
 * derivation table in docs/api/roadmap.md, first match wins.
 */
export function boardColumn({
  item,
  runStatus,
  role,
  routingPending,
}: BoardColumnInput): { column: BoardColumn; needsYou?: NeedsYou } | null {
  const { lifecycle, resolution, requestedChange } = item;
  // Row 1: an agent filed it and nobody has decided yet.
  if (lifecycle === "triage") return { column: "needs-you", needsYou: "triage" };
  // Row 2: an old synced copy.
  if (lifecycle === "archived" && !resolution) return null;
  // Row 3
  if (lifecycle === "done" || lifecycle === "archived") return { column: "done" };
  // Row 4: the run asked to close it; only the operator can.
  if (lifecycle === "failed" && requestedChange && requestedChange.change !== "done") {
    return { column: "needs-you", needsYou: "close-request" };
  }
  // Row 5
  if (lifecycle === "failed") return { column: "needs-you", needsYou: "failed" };
  // Row 6
  if (lifecycle === "awaiting-merge") return { column: "awaiting-merge" };
  // Row 7
  if (lifecycle === "enqueued" && routingPending) {
    return { column: "needs-you", needsYou: "routing" };
  }
  if (lifecycle === "running") {
    // Row 8
    if (runStatus && STUCK.has(runStatus)) return { column: "needs-you", needsYou: "run" };
    // Row 9
    if (role === "testing") return { column: "testing" };
    // Row 10
    if (role === "review") return { column: "review" };
  }
  // Row 11
  if (lifecycle === "running" || lifecycle === "external") return { column: "in-progress" };
  // Row 12
  return { column: "todo" };
}
