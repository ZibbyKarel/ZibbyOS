import type { Meta, StoryObj } from "@storybook/react";
import { CascadeLegend } from "./CascadeLegend";

const meta: Meta<typeof CascadeLegend> = {
  title: "DesignSystem/CascadeLegend",
  component: CascadeLegend,
};
export default meta;

export const Overview: StoryObj<typeof CascadeLegend> = {
  render: () => (
    <div className="w-[270px] bg-panel">
      <CascadeLegend />
    </div>
  ),
};
