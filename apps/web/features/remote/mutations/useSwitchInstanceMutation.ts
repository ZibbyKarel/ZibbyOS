import { useMutation } from "@tanstack/react-query";
import { getDesktopInstances } from "../../../state/desktopTarget";

/** Switches the desktop app to an instance (`null` = this computer). Main relaunches the app,
 *  or resolves `"cancelled"` when the operator keeps busy local runs. */
export function useSwitchInstanceMutation() {
  return useMutation({
    mutationFn: (instanceId: string | null) => {
      const bridge = getDesktopInstances();
      if (!bridge) throw new Error("no desktop bridge");
      return bridge.switchTo(instanceId);
    },
  });
}
