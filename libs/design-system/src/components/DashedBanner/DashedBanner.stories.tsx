import type { Meta, StoryObj } from "@storybook/react";
import { DashedBanner } from "./DashedBanner";

const meta: Meta<typeof DashedBanner> = {
  title: "DesignSystem/DashedBanner",
  component: DashedBanner,
};
export default meta;

export const Overview: StoryObj<typeof DashedBanner> = {
  render: () => (
    <div className="bg-panel p-6">
      <DashedBanner>
        <b>Everything is inherited.</b> Click a cell to set it differently.
      </DashedBanner>
    </div>
  ),
};
