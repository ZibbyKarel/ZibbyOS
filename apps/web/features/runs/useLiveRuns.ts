"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getRecentArchivedRunsQueryKey } from "./queries/useRecentArchivedRunsQuery";
import { useRunsQuery } from "./queries/useRunsQuery";
import { onRunEvent } from "./runEvents";
import type { RunView } from "./run";

const LIVE_STATES = new Set([
  "pending",
  "running",
  "awaiting-approval",
  // Parked after exhausted retries: no process, but it holds a run slot and waits on the operator.
  "parked",
  "paused-limit",
  "queued",
  "scheduled",
  "held",
]);

const TERMINAL_STATES = new Set(["done", "error", "interrupted", "parked"]);

/** The live (running or waiting) runs — the one source for both the list and the dock badge. */
export function useLiveRuns(): RunView[] {
  return useLiveRunsSnapshot().runs;
}

/** {@link useLiveRuns} plus when the feed was fetched — for merging with another feed (todo-16). */
export function useLiveRunsSnapshot(): { runs: RunView[]; updatedAt: number } {
  const { runs, dataUpdatedAt } = useRunsQuery();
  return { runs: runs.filter((r) => LIVE_STATES.has(r.status)), updatedAt: dataUpdatedAt };
}

/** Refetch the "Hotové" list whenever a run event reports a terminal status. */
export function useInvalidateOnTerminalRun(limit: number) {
  const qc = useQueryClient();
  useEffect(
    () =>
      onRunEvent((event) => {
        if (event.status && TERMINAL_STATES.has(event.status))
          void qc.invalidateQueries({ queryKey: getRecentArchivedRunsQueryKey(limit) });
      }),
    [qc, limit],
  );
}
