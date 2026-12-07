import type { ReactNode } from "react";
import { cn } from "../../utils/cn";

export enum StickyLabelTestId {
  Root = "sticky-label-root",
}

export interface StickyLabelProps {
  children: ReactNode;
  /** Background the header covers the scrolling rows with; match the host (`panel` default, `bg` for ambient widgets). */
  surface?: "panel" | "bg";
}

/** A mono group header (a day in a feed) that sticks to the top of its scroll container. */
export function StickyLabel({ children, surface = "panel" }: StickyLabelProps) {
  return (
    <div
      className={cn(
        "sticky top-0 z-[1] px-[6px] pt-[8px] pb-[4px] font-mono text-[11px] text-ink-3",
        surface === "bg" ? "bg-bg" : "bg-panel",
      )}
      data-testid={StickyLabelTestId.Root}
    >
      {children}
    </div>
  );
}
