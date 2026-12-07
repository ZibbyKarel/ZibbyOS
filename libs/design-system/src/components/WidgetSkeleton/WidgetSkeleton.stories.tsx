import type { Meta, StoryObj } from "@storybook/react";
import { WidgetSkeleton } from "./WidgetSkeleton";

const meta: Meta<typeof WidgetSkeleton> = {
  title: "DesignSystem/WidgetSkeleton",
  component: WidgetSkeleton,
  args: { kind: "rail", label: "Loading" },
  decorators: [(Story) => <div className="w-[360px]">{Story()}</div>],
};
export default meta;

type Story = StoryObj<typeof WidgetSkeleton>;

export const Rail: Story = {};
export const Hero: Story = { args: { kind: "hero" } };
export const Numerals: Story = { args: { kind: "num" } };
export const Axis: Story = { args: { kind: "axis" } };
export const Tiles: Story = { args: { kind: "tiles" } };
export const Lines: Story = { args: { kind: "lines" } };
export const Chips: Story = { args: { kind: "chips" } };
export const Cards: Story = { args: { kind: "cards" } };
export const Meters: Story = { args: { kind: "meters" } };
export const Tree: Story = { args: { kind: "tree" } };
export const Paper: Story = { args: { kind: "paper" } };
