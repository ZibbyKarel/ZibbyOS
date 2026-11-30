"use client";

import type { AutopilotMode } from "@zibby/contracts";
import { useCallback } from "react";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useSetAutopilotMutation } from "../mutations";
import type { SaveResult } from "./useSaveAutomation";

/** Writes ZIBBY's mode (the TopBar switch); the table and the pause flag are never sent. */
export function useSaveMode() {
  const { mutateAsync } = useSetAutopilotMutation();
  return useCallback(
    async (mode: AutopilotMode): Promise<SaveResult> => {
      try {
        await mutateAsync({ body: { mode } });
        return "ok";
      } catch (error) {
        return isOperatorTokenError(error) ? "locked" : "failed";
      }
    },
    [mutateAsync],
  );
}
