"use client";

import { useSyncExternalStore } from "react";
import {
  type DesktopInstancesBridge,
  type DesktopTarget,
  getDesktopInstances,
  getDesktopTarget,
} from "../../state/desktopTarget";

const subscribe = () => () => {};

/**
 * The desktop target and instances bridge, read only once hydrated: the server render has no
 * bridge, so the first client render must not have one either (no hydration mismatch).
 */
export function useDesktopBridge(): {
  target: DesktopTarget | null;
  instances: DesktopInstancesBridge | null;
} {
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return hydrated
    ? { target: getDesktopTarget(), instances: getDesktopInstances() }
    : { target: null, instances: null };
}

/** Hydration-safe `isRemoteMode()` for render. */
export function useIsRemoteMode(): boolean {
  return useDesktopBridge().target?.mode === "remote";
}
