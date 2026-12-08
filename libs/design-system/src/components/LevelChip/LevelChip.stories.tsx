import type { Meta, StoryObj } from "@storybook/react";
import type { AutonomyLevel } from "../AutonomyLevelLabel/AutonomyLevelLabel";
import { LevelChip, type LevelChipVariant, LevelGlyph } from "./LevelChip";

const meta: Meta<typeof LevelChip> = { title: "DesignSystem/LevelChip", component: LevelChip };
export default meta;

const levels: [AutonomyLevel, string][] = [
  ["manual", "Manual"],
  ["semi", "Semi-auto"],
  ["auto", "Auto"],
];
const variants: LevelChipVariant[] = ["outline", "filled", "result"];

export const Variants: StoryObj<typeof LevelChip> = {
  render: () => (
    <div className="flex flex-col gap-3 bg-panel p-6">
      {variants.map((variant) => (
        <div className="flex items-center gap-3" key={variant}>
          {levels.map(([level, label]) => (
            <LevelChip key={level} level={level} variant={variant}>
              {label}
            </LevelChip>
          ))}
          <LevelChip struck level="auto" variant={variant}>
            Struck
          </LevelChip>
        </div>
      ))}
      <div className="flex items-center gap-3 text-ink-2">
        {levels.map(([level]) => (
          <LevelGlyph key={level} level={level} />
        ))}
      </div>
    </div>
  ),
};
