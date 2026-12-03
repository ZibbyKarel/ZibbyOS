import type { ReactNode } from "react";
import { cn } from "../../utils/cn";

export enum AutonomyLevelLabelTestId {
  Root = "autonomy-level-label",
}

export type AutonomyLevel = "manual" | "semi" | "auto";

/** The text colour of each autonomy level's name (the levels table headers and every level label). */
export const autonomyLevelTextClass: Record<AutonomyLevel, string> = {
  manual: "text-ink-3",
  semi: "text-state-work",
  auto: "text-accent-fg",
};

export interface AutonomyLevelLabelProps {
  level: AutonomyLevel;
  /** The (translated) level name. */
  children: ReactNode;
}

/** A level name (Manual / Poloautomat / Automat) in the colour the levels table gives it. */
export function AutonomyLevelLabel({ level, children }: AutonomyLevelLabelProps) {
  return (
    <span
      className={cn("font-semibold", autonomyLevelTextClass[level])}
      data-level={level}
      data-testid={AutonomyLevelLabelTestId.Root}
    >
      {children}
    </span>
  );
}
