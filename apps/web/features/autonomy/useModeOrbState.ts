import type { ZibbyOrbState } from "@zibby/design-system";
import { PILL_ORB, pillKey } from "./autonomy";
import { useAutonomyQuery } from "./queries";

/** Static orb state for the duty state (off duty sleeps, on duty speaks). */
export function useModeOrbState(): ZibbyOrbState {
  const { data } = useAutonomyQuery();
  return PILL_ORB[pillKey(data?.paused ?? false)];
}
