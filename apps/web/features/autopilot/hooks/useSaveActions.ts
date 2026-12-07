"use client";

import type { AutonomyActions } from "@zibby/contracts";
import { useCallback } from "react";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useSetAutopilotMutation } from "../mutations";
import type { SaveResult } from "./useSaveAutomation";

/** Writes the whole action tree (raising needs the operator token: a 401 is `locked`). */
export function useSaveActions() {
  const { mutateAsync } = useSetAutopilotMutation();
  return useCallback(
    async (actions: AutonomyActions): Promise<SaveResult> => {
      try {
        await mutateAsync({ body: { actions } });
        return "ok";
      } catch (error) {
        return isOperatorTokenError(error) ? "locked" : "failed";
      }
    },
    [mutateAsync],
  );
}
