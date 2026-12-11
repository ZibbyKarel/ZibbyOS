import type { Meta, StoryObj } from "@storybook/react";
import { WideSplit } from "./WideSplit";

const meta: Meta<typeof WideSplit> = { title: "DesignSystem/WideSplit", component: WideSplit };
export default meta;

export const Split: StoryObj<typeof WideSplit> = {
  render: () => <WideSplit aside={<p>Aside</p>}>Main</WideSplit>,
};

export const Side: StoryObj<typeof WideSplit> = {
  render: () => (
    <WideSplit aside={<p>Side column</p>} layout="side">
      Main
    </WideSplit>
  ),
};
