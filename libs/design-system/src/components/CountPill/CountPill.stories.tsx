import type { Meta, StoryObj } from "@storybook/react";
import { CountPill } from "./CountPill";

const meta: Meta<typeof CountPill> = { title: "DesignSystem/CountPill", component: CountPill };
export default meta;

export const Overview: StoryObj<typeof CountPill> = {
  render: () => (
    <div className="flex gap-3 bg-panel p-6">
      <CountPill>2</CountPill>
      <CountPill>12</CountPill>
    </div>
  ),
};
