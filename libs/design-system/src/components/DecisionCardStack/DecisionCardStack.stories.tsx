import type { Meta, StoryObj } from "@storybook/react";
import { DecisionCard } from "../DecisionCard/DecisionCard";
import { DecisionCardStack } from "./DecisionCardStack";

const meta: Meta<typeof DecisionCardStack> = {
  title: "DesignSystem/DecisionCardStack",
  component: DecisionCardStack,
};
export default meta;

export const Stack: StoryObj<typeof DecisionCardStack> = {
  render: () => (
    <DecisionCardStack>
      {["One", "Two", "Three"].map((t) => (
        <DecisionCard context="pattern · 2h" key={t} title={t} />
      ))}
    </DecisionCardStack>
  ),
};
