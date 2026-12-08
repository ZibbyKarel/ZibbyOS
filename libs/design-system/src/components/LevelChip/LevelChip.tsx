import type { ReactNode } from "react";
import { cn } from "../../utils/cn";
import type { AutonomyLevel } from "../AutonomyLevelLabel/AutonomyLevelLabel";

export enum LevelChipTestId {
  Root = "level-chip-root",
  Glyph = "level-chip-glyph",
}

/** `outline`: neutral pill, glyph tinted by level. `filled`: the level's own fill (current column).
 *  `result`: the squarer, bolder "what applies" badge. */
export type LevelChipVariant = "outline" | "filled" | "result";

const glyphToneClass: Record<AutonomyLevel, string> = {
  manual: "text-state-idle",
  semi: "text-state-work",
  auto: "text-accent",
};

const glyphFillClass: Record<AutonomyLevel, string> = {
  manual: "",
  semi: "bg-[linear-gradient(90deg,currentColor_50%,transparent_50%)]",
  auto: "bg-current",
};

export interface LevelGlyphProps {
  level: AutonomyLevel;
  /** `level` (default): tinted by the level. `current`: inherits the text colour. */
  tone?: "level" | "current";
  className?: string;
}

/** The 9px autonomy ring: empty = manual, half-filled = semi, filled = auto. */
export function LevelGlyph({ level, tone = "level", className }: LevelGlyphProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "box-border inline-block size-[9px] flex-none rounded-full border-[1.5px] border-current",
        glyphFillClass[level],
        tone === "level" && glyphToneClass[level],
        className,
      )}
      data-level={level}
      data-testid={LevelChipTestId.Glyph}
    />
  );
}

const filledClass: Record<AutonomyLevel, string> = {
  manual: "border-ink-3 bg-raised text-ink",
  semi: "border-state-work bg-state-work text-on-status",
  auto: "border-accent bg-accent text-accent-contrast",
};

const resultClass: Record<AutonomyLevel, string> = {
  manual: "border-ink-3 bg-raised text-ink",
  semi: "border-transparent bg-state-work text-on-status",
  auto: "border-transparent bg-accent text-accent-contrast",
};

export interface LevelChipProps {
  level: AutonomyLevel;
  /** The (translated) level name. */
  children: ReactNode;
  variant?: LevelChipVariant;
  /** Overridden further along the cascade: dimmed, label struck through. */
  struck?: boolean;
}

/** An autonomy level as a chip: glyph + name, in the cascade's level colour language. */
export function LevelChip({ level, children, variant = "outline", struck }: LevelChipProps) {
  const result = variant === "result";
  return (
    <span
      className={cn(
        "relative z-[1] inline-flex items-center whitespace-nowrap border",
        result
          ? "h-[26px] gap-[7px] rounded-[7px] pl-[9px] pr-[11px] text-[12.5px] font-semibold"
          : "h-6 gap-1.5 rounded-full pl-2 pr-[9px] text-[12px] font-medium",
        variant === "outline" && "border-line-2 bg-panel text-ink-2",
        variant === "filled" && filledClass[level],
        result && resultClass[level],
        struck && "opacity-60",
      )}
      data-level={level}
      data-struck={struck ? "true" : undefined}
      data-testid={LevelChipTestId.Root}
      data-variant={variant}
    >
      <LevelGlyph
        className={variant === "filled" && level === "manual" ? "text-ink-2" : undefined}
        level={level}
        tone={variant === "outline" ? "level" : "current"}
      />
      <span className={cn(struck && "line-through")}>{children}</span>
    </span>
  );
}
