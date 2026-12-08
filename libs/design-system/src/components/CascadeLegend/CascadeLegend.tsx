import { cn } from "../../utils/cn";
import type { AutonomyLevel } from "../AutonomyLevelLabel/AutonomyLevelLabel";
import { CountPill } from "../CountPill/CountPill";
import { LevelGlyph } from "../LevelChip/LevelChip";

export enum CascadeLegendTestId {
  Root = "cascade-legend-root",
  /** Suffixed with the level. */
  Level = "cascade-legend-level",
  Inherit = "cascade-legend-inherit",
  Overridden = "cascade-legend-overridden",
  Own = "cascade-legend-own",
}

export interface CascadeLegendLabels {
  levels?: Record<AutonomyLevel, string>;
  /** "inherited" — next to the coloured line. */
  inherit?: string;
  /** "overridden" — next to the struck example. */
  overridden?: string;
  /** "own" — next to the count pill. */
  own?: string;
  /** The word shown struck through in the example. */
  struckExample?: string;
}

export interface CascadeLegendProps extends CascadeLegendLabels {
  /** The number in the example pill. */
  count?: number;
}

const defaultLevels: Record<AutonomyLevel, string> = {
  manual: "Manual",
  semi: "Semi-auto",
  auto: "Auto",
};

/** The cascade's key: the three level glyphs, the inherit line, the struck "overridden" and the count pill. */
export function CascadeLegend({
  levels = defaultLevels,
  inherit = "inherited",
  overridden = "overridden",
  own = "own",
  struckExample,
  count = 3,
}: CascadeLegendProps) {
  const item = "inline-flex items-center gap-[7px]";
  return (
    <div
      className="grid grid-cols-2 gap-x-2.5 gap-y-[7px] border-t border-line px-3.5 pb-3.5 pt-3 text-[11.5px] text-ink-2"
      data-testid={CascadeLegendTestId.Root}
    >
      {(["manual", "semi", "auto"] as const).map((level) => (
        <span className={item} data-testid={`${CascadeLegendTestId.Level}-${level}`} key={level}>
          <LevelGlyph level={level} />
          {levels[level]}
        </span>
      ))}
      <span className={item} data-testid={CascadeLegendTestId.Inherit}>
        <span aria-hidden="true" className="h-0.5 w-[22px] rounded-sm bg-state-work opacity-60" />
        {inherit}
      </span>
      <span className={item} data-testid={CascadeLegendTestId.Overridden}>
        <span className={cn("text-ink-3 line-through")}>{struckExample ?? levels.auto}</span>
        {overridden}
      </span>
      <span className={item} data-testid={CascadeLegendTestId.Own}>
        <CountPill>{count}</CountPill>
        {own}
      </span>
    </div>
  );
}
