import type { ReactNode } from "react";
import { Icon, type IconName } from "../Icon/Icon";

export enum DashedBannerTestId {
  Root = "dashed-banner-root",
}

export interface DashedBannerProps {
  icon?: IconName;
  children: ReactNode;
}

/** A quiet dashed-outline note (an empty state that stays inside the page flow). */
export function DashedBanner({ icon = "arrow", children }: DashedBannerProps) {
  return (
    <div
      className="flex items-center gap-3 rounded-[10px] border border-dashed border-line-2 px-3.5 py-3 text-[13px] text-ink-2"
      data-testid={DashedBannerTestId.Root}
    >
      <Icon name={icon} size="sm" />
      <span>{children}</span>
    </div>
  );
}
