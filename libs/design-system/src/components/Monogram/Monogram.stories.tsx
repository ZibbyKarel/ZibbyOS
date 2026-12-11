import type { Meta, StoryObj } from "@storybook/react";
import { Monogram } from "./Monogram";

const meta: Meta<typeof Monogram> = {
  title: "DesignSystem/Monogram",
  component: Monogram,
  args: { name: "Architekt", size: "md" },
  argTypes: { size: { control: "inline-radio", options: ["xs", "sm", "md", "lg"] } },
};
export default meta;
export const Default: StoryObj<typeof Monogram> = {};
export const Sizes: StoryObj<typeof Monogram> = {
  render: () => (
    <div className="flex items-center gap-3">
      {(["xs", "sm", "md", "lg"] as const).map((size) => (
        <Monogram key={size} name="Karel Zíbar" size={size} />
      ))}
    </div>
  ),
};
