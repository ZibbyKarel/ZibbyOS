import type { Meta, StoryObj } from "@storybook/react";
import { StickyLabel } from "./StickyLabel";

const meta: Meta<typeof StickyLabel> = {
  title: "DesignSystem/StickyLabel",
  component: StickyLabel,
};
export default meta;

export const Day: StoryObj<typeof StickyLabel> = { args: { children: "Today" } };
