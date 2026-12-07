"use client";

import type { ReactNode } from "react";
import { AppearanceProvider } from "../../../state/appearance";
import { isInstanceTokenError } from "../../../state/instanceAuth";
import { useInstanceSessionQuery } from "../queries";
import { UnlockScreen } from "./UnlockScreen";

export interface InstanceAuthGateProps {
  children: ReactNode;
}

/**
 * Renders the app only once this browser carries the instance token. An instance 401 shows the
 * Unlock screen instead; any other failure (API down) renders the app, whose offline UI applies.
 * Sits outside `RunEventsProvider`, so `/api/events` opens only after unlock.
 */
export function InstanceAuthGate({ children }: InstanceAuthGateProps) {
  const { isPending, error } = useInstanceSessionQuery();
  if (isPending) return null;
  if (isInstanceTokenError(error)) {
    return (
      <AppearanceProvider>
        <UnlockScreen />
      </AppearanceProvider>
    );
  }
  return children;
}
