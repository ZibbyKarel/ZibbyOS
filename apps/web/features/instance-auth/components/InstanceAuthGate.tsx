"use client";

import { type ReactNode, useEffect, useState } from "react";
import { AppearanceProvider } from "../../../state/appearance";
import { isInstanceTokenError } from "../../../state/instanceAuth";
import { useInstanceSessionQuery } from "../queries";
import { InstanceNoAnswerScreen } from "./InstanceNoAnswerScreen";
import { UnlockScreen } from "./UnlockScreen";

/** How long the session probe may stay unanswered before the gate says so (todo-40). */
export const INSTANCE_PROBE_TIMEOUT_MS = 8000;

export interface InstanceAuthGateProps {
  children: ReactNode;
}

/**
 * Renders the app only once this browser carries the instance token. An instance 401 shows the
 * Unlock screen instead; any other failure (API down) renders the app, whose offline UI applies.
 * A probe still pending after {@link INSTANCE_PROBE_TIMEOUT_MS} (an unanswered SYN can take a
 * minute to fail) shows the no-answer screen, with Back to this computer in remote mode.
 * Sits outside `RunEventsProvider`, so `/api/events` opens only after unlock.
 */
export function InstanceAuthGate({ children }: InstanceAuthGateProps) {
  const { isPending, error } = useInstanceSessionQuery();
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    if (!isPending) return;
    const id = setTimeout(() => setTimedOut(true), INSTANCE_PROBE_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [isPending]);

  if (isPending) {
    return timedOut ? (
      <AppearanceProvider>
        <InstanceNoAnswerScreen />
      </AppearanceProvider>
    ) : null;
  }
  if (isInstanceTokenError(error)) {
    return (
      <AppearanceProvider>
        <UnlockScreen />
      </AppearanceProvider>
    );
  }
  return children;
}
