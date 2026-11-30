"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

const isFramed = () => {
  try {
    return window.self !== window.top;
  } catch {
    // A cross-origin parent throws on `window.top` access — that is still a frame.
    return true;
  }
};

/**
 * Whether the app runs inside a frame (the chat's page panel shows an internal route in an
 * iframe). Read from `window`, not a query param, so it survives in-frame client navigation.
 * Server render and hydration report `false`.
 */
export function useIsEmbedded(): boolean {
  return useSyncExternalStore(subscribe, isFramed, () => false);
}
