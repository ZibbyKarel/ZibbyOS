"use client";

import { useEffect, useState } from "react";
import type { BrowserLiveEvent } from "@zibby/contracts";
import { API_URL } from "../../state/api";

export interface BrowserLiveState {
  /** `connecting` until the first status event; `offline` = no browser behind the profile. */
  status: "connecting" | "offline" | "live";
  url: string;
  title: string;
  /** Latest screencast frame as a data URL; null until one arrives. */
  frame: string | null;
}

const INITIAL: BrowserLiveState = { status: "connecting", url: "", title: "", frame: null };

/** Folds one SSE event into the view state (pure, so it is unit-testable). */
export function applyBrowserLiveEvent(
  state: BrowserLiveState,
  event: BrowserLiveEvent,
): BrowserLiveState {
  switch (event.type) {
    case "status":
      // A gone browser keeps its last frame on screen, dimmed by the panel via `offline`.
      return { ...state, status: event.state };
    case "info":
      return { ...state, url: event.url, title: event.title };
    case "frame":
      return { ...state, frame: `data:image/jpeg;base64,${event.data}` };
  }
}

/** Subscribes to `/api/browser/live/stream` for as long as the panel is mounted. */
export function useBrowserLive(profile = "chat"): BrowserLiveState {
  const [state, setState] = useState<BrowserLiveState>(INITIAL);
  useEffect(() => {
    if (!API_URL || typeof EventSource === "undefined") return;
    const source = new EventSource(
      `${API_URL}/api/browser/live/stream?profile=${encodeURIComponent(profile)}`,
      { withCredentials: true },
    );
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as BrowserLiveEvent;
        setState((s) => applyBrowserLiveEvent(s, event));
      } catch {
        // A malformed frame is skipped; the next one repaints.
      }
    };
    return () => source.close();
  }, [profile]);
  return state;
}
