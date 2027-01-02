import type { WorkflowPhase } from "@zibby/contracts";

/**
 * Whether `next` pins, changes or drops an `engine` / `engineModel` compared with `stored`:
 * per phase id, and per branch id inside the same phase. A phase or branch without a stored
 * twin counts as unpinned.
 */
export function workflowPinsChanged(
  stored: readonly WorkflowPhase[],
  next: readonly WorkflowPhase[],
): boolean {
  return next.some((p) => {
    const cur = stored.find((s) => s.id === p.id);
    if (p.engine !== cur?.engine || p.engineModel !== cur?.engineModel) return true;
    // Inline agent branches carry their own engine pin.
    return (p.branches ?? []).some((b) => {
      const curB = cur?.branches?.find((s) => s.id === b.id);
      return b.engine !== curB?.engine || b.engineModel !== curB?.engineModel;
    });
  });
}
