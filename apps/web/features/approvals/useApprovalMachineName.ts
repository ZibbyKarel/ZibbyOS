import { useDesktopBridge } from "../remote/useDesktopBridge";
import { useMachineIdentityQuery } from "../machine/queries";

/**
 * Which machine an approval decision lands on: this instance's name, else its hostname, else the
 * desktop target's name (todo-40). `null` while unknown, so callers fall back to the plain copy.
 */
export function useApprovalMachineName(): string | null {
  const { data: identity } = useMachineIdentityQuery();
  const { target } = useDesktopBridge();
  return identity?.name ?? identity?.hostname ?? target?.name ?? null;
}
