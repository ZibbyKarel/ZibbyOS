import { useQuery } from "@tanstack/react-query";
import { getDesktopInstances } from "../../../state/desktopTarget";

/** Cache key for the desktop app's known instances. */
export function getDesktopInstancesQueryKey() {
  return ["desktop-instances"] as const;
}

/** The remote instances the desktop app knows, with a fresh online probe each (main does the
 *  probing). Never fetches on its own: the switcher refetches when its menu opens, so the
 *  header mount doesn't probe every instance. */
export function useDesktopInstancesQuery() {
  const bridge = getDesktopInstances();
  return useQuery({
    queryKey: getDesktopInstancesQueryKey(),
    queryFn: () => bridge?.list() ?? Promise.resolve([]),
    enabled: false,
  });
}
