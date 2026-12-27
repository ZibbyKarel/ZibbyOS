import type { Meta, StoryObj } from "@storybook/react";
import { CountGrid } from "./CountGrid";

const meta: Meta<typeof CountGrid> = {
  title: "DesignSystem/CountGrid",
  component: CountGrid,
  args: {
    items: [
      { id: "a", label: "Běží", value: 2, tone: "run" },
      { id: "b", label: "Čeká", value: 0, tone: "warn" },
    ],
  },
};
export default meta;
export const Default: StoryObj<typeof CountGrid> = {};

export const NarrowLabels: StoryObj<typeof CountGrid> = {
  args: {
    items: [
      { id: "a", label: "Čeká na tebe", value: 6, tone: "warn" },
      { id: "b", label: "Rozpracované", value: 1, tone: "run" },
      { id: "c", label: "Čeká na merge", value: 1, tone: "idle" },
    ],
  },
  render: (args) => (
    <div className="w-72">
      <CountGrid {...args} />
    </div>
  ),
};
