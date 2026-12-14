"use client";

import type { AutonomyMode } from "@zibby/contracts";
import { useCallback } from "react";
import { isOperatorTokenError } from "../../../state/operatorToken";
import { useSetAutonomyMutation } from "../mutations";
import type { SaveResult } from "./useSaveAutomation";

/** Writes ZIBBY's mode (the TopBar switch); the table and the pause flag are never sent. */
export function useSaveMode() {
  const { mutateAsync } = useSetAutonomyMutation();
  return useCallback(
    async (mode: AutonomyMode): Promise<SaveResult> => {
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
