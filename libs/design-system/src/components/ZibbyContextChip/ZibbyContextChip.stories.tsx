import type { Meta, StoryObj } from "@storybook/react";
import { ZibbyContextChip } from "./ZibbyContextChip";

const meta: Meta<typeof ZibbyContextChip> = {
  title: "Zibby/ZibbyContextChip",
  component: ZibbyContextChip,
  tags: ["autodocs"],
};
export default meta;
type Story = StoryObj<typeof ZibbyContextChip>;

export const Default: Story = {
  args: {
    label: "About",
    children: "PR #47385",
    closeLabel: "Remove the context",
    onClose: () => {},
  },
};
