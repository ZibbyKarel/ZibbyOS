import type { StateTone } from "@zibby/design-system";
import type { ZibbyOrbState } from "./orbState";

const TONE: Partial<Record<ZibbyOrbState, StateTone>> = {
  needs: "blocked",
  error: "error",
  done: "done",
  work: "working",
  think: "thinking",
  search: "thinking",
  speak: "thinking",
};

/**
 * Orb state → the one state tone every Zibby surface (status dot, orb ring, rail) shares.
 * `listen` is also the idle-open state, so it only reads as live while the mic is.
 */
export function orbStateTone(state: ZibbyOrbState, micLive: boolean): StateTone {
  if (state === "listen") return micLive ? "thinking" : "idle";
  return TONE[state] ?? "idle";
}
