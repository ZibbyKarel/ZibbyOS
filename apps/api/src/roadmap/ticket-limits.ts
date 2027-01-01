import {
  type ProjectBudget,
  type RoadmapItem,
  type ScheduledTask,
  isGoalOwned,
} from "@zibby/contracts";

export type TicketLimitVerdict =
  | { ok: true }
  | { ok: false; reason: "wip" | "attempts" | "cost"; used: number; cap: number };

/** May a ticket start a new attempt? The per-ticket caps are checked before the project's WIP. */
export function ticketLimitVerdict(input: {
  budget: ProjectBudget | undefined;
  inFlight: number;
  attempts: number;
  spendUsd: number;
}): TicketLimitVerdict {
  const { budget, inFlight, attempts, spendUsd } = input;
  const checks = [
    ["attempts", attempts, budget?.ticketMaxAttempts],
    ["cost", spendUsd, budget?.ticketCostCapUsd],
    ["wip", inFlight, budget?.wipLimit],
  ] as const;
  for (const [reason, used, cap] of checks) {
    if (cap !== undefined && used >= cap) return { ok: false, reason, used, cap };
  }
  return { ok: true };
}

/**
 * Tickets that hold a WIP slot: `running`, and `awaiting-merge` with a readable PR number. A
 * merge releases by number, so a ticket without one would hold its slot for ever. Goal-owned
 * items are the goal's work, which the gate neither plays nor reconciles: they hold no slot.
 */
export function inFlightCount(items: RoadmapItem[]): number {
  return items.filter(
    (i) =>
      !isGoalOwned(i) &&
      (i.lifecycle === "running" ||
        (i.lifecycle === "awaiting-merge" && i.runs.at(-1)?.prNumber !== undefined)),
  ).length;
}

/** The tasks of a ticket's PR review passes: attempts and spend of the ticket include them. */
export function reviewPassTaskIds(
  tasks: readonly ScheduledTask[],
  projectId: string,
  itemId: string,
): string[] {
  return tasks
    .filter((t) => t.reworkOfTaskId && t.roadmapItemId === itemId && t.projectId === projectId)
    .map((t) => t.id);
}
