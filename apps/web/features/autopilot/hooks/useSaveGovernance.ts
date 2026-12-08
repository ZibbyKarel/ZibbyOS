"use client";

import type { AutonomyActions, AutopilotAutomation } from "@zibby/contracts";
import { useCallback } from "react";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useSetAutopilotMutation } from "../mutations";
import type { SaveResult } from "./useSaveAutomation";

/** Writes actions and automation in ONE request (a node reset must not be two racing saves). */
export function useSaveGovernance() {
  const { mutateAsync } = useSetAutopilotMutation();
  return useCallback(
    async (actions: AutonomyActions, automation: AutopilotAutomation): Promise<SaveResult> => {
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
