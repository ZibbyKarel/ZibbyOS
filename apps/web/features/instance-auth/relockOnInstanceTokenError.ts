import type { QueryClient } from "@tanstack/react-query";
import { isInstanceTokenError } from "../../state/instanceAuth";
import { getInstanceSessionQueryKey } from "./queries";

/**
 * Wired into the app's `QueryCache`/`MutationCache` `onError`: an instance-token 401 on any
 * call re-checks the session, so `InstanceAuthGate` swaps the app for Unlock. The session
 * probe's own 401, and any 401 while Unlock already shows, are skipped (no loop, no reset).
 */
export function relockOnInstanceTokenError(
  client: QueryClient,
  error: unknown,
  queryKey?: readonly unknown[],
): void {
  if (!isInstanceTokenError(error)) return;
  const sessionKey = getInstanceSessionQueryKey();
  if (queryKey?.[0] === sessionKey[0]) return;
  // Unlock already shows. Re-fetching an error-only query resets it to pending, which would
  // unmount Unlock and drop the pasted token and its "doesn't match" message.
  if (isInstanceTokenError(client.getQueryState(sessionKey)?.error)) return;
  // `cancelRefetch: false`: N parallel 401s join the probe already in flight instead of
  // cancelling and restarting it N times.
  void client.invalidateQueries({ queryKey: sessionKey }, { cancelRefetch: false });
}
