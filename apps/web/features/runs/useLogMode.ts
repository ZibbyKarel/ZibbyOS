"use client";

import { useSyncExternalStore } from "react";

export type LogMode = "focus" | "full";

export const LOG_MODE_STORAGE_KEY = "zibby.logMode";

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
/** Default focus; only an explicit "full" shows the whole log. */
const read = (): LogMode => {
  try {
    return localStorage.getItem(LOG_MODE_STORAGE_KEY) === "full" ? "full" : "focus";
  } catch {
    return "focus";
  }
};
const setLogMode = (mode: LogMode): void => {
  try {
    localStorage.setItem(LOG_MODE_STORAGE_KEY, mode);
  } catch {
    /* storage blocked — the mode just won't persist */
  }
  listeners.forEach((l) => l());
};

/**
 * The live-log display mode, shared by every log on the page (one store, one
 * localStorage key) — switching it on one screen switches it everywhere.
 */
export function useLogMode(): [LogMode, (mode: LogMode) => void] {
  return [useSyncExternalStore(subscribe, read, () => "focus" as const), setLogMode];
}
