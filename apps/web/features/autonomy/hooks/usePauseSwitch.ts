"use client";

import type { AutonomyAutomation } from "@zibby/contracts";
import { useState } from "react";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { EMPTY_AUTOMATION } from "../autonomy";
import { useSetAutonomyMutation } from "../mutations";
import { useAutonomyQuery } from "../queries";

export type PauseError = "token" | "failed" | null;

/**
 * Resuming autonomy needs the operator token, so a 401 surfaces as `error: "token"` (the TopBar
 * menu shows the field to store one).
 */
export function usePauseSwitch() {
  const { data } = useAutonomyQuery();
  const set = useSetAutonomyMutation();
  const [error, setError] = useState<PauseError>(null);
  const paused = data?.paused ?? false;
  const automation: AutonomyAutomation = data?.automation ?? EMPTY_AUTOMATION;

  return {
    paused,
    automation,
    pendingApprovals: data?.pendingApprovals ?? 0,
    /** Lift the pause: always sends `paused: false`, so a retry after the state changed never re-pauses. */
    resume: () => {
      setError(null);
      set.mutate(
        { body: { paused: false } },
        { onError: (e) => setError(isOperatorTokenError(e) ? "token" : "failed") },
      );
    },
    /** Pause: tokenless. */
    pause: () => {
      setError(null);
      set.mutate({ body: { paused: true } }, { onError: () => setError("failed") });
    },
    pending: set.isPending,
    error,
  };
}
