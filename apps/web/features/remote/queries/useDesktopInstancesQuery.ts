import { useQuery } from "@tanstack/react-query";
import { getDesktopInstances } from "../../../state/desktopTarget";

/** Cache key for the desktop app's known instances. */
export function getDesktopInstancesQueryKey() {
  return ["desktop-instances"] as const;
}

/** The remote instances the desktop app knows, with a fresh online probe each (main does the
 *  probing). Disabled without the bridge (plain browser). */
export function useDesktopInstancesQuery() {
  const bridge = getDesktopInstances();
  return useQuery({
    queryKey: getDesktopInstancesQueryKey(),
    queryFn: () => bridge?.list() ?? Promise.resolve([]),
    enabled: bridge !== null,
  });
}
