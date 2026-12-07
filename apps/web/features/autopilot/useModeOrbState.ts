import type { ZibbyOrbState } from "@zibby/design-system";
import { PILL_ORB, pillKey } from "./autonomy";
import { useAutopilotQuery } from "./queries";

/** Static orb state for the current autonomy mode (paused/manual sleep, semi think, auto speak). */
export function useModeOrbState(): ZibbyOrbState {
  const { data } = useAutopilotQuery();
  return PILL_ORB[pillKey(data?.paused ?? false, data?.mode ?? "manual")];
}
