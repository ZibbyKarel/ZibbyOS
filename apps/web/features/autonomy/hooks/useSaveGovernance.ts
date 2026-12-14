"use client";

import type { AutonomyActions, AutonomyAutomation } from "@zibby/contracts";
import { useCallback } from "react";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useSetAutonomyMutation } from "../mutations";
import type { SaveResult } from "./useSaveAutomation";

/** Writes actions and automation in ONE request (a node reset must not be two racing saves). */
export function useSaveGovernance() {
  const { mutateAsync } = useSetAutonomyMutation();
  return useCallback(
    async (actions: AutonomyActions, automation: AutonomyAutomation): Promise<SaveResult> => {
      try {
        await mutateAsync({ body: { actions, automation } });
        return "ok";
      } catch (error) {
        return isOperatorTokenError(error) ? "locked" : "failed";
      }
    },
    [mutateAsync],
  );
}
