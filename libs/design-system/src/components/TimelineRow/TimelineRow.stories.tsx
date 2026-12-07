import type { Meta, StoryObj } from "@storybook/react";
import { TimelineRow } from "./TimelineRow";

const meta: Meta<typeof TimelineRow> = {
  title: "DesignSystem/TimelineRow",
  component: TimelineRow,
  args: {
    icon: <span>◇</span>,
    title: "Sync Jira",
    schedule: "every 3 h",
    countdown: "in 1 h 49 min",
  },
  decorators: [
    (Story) => (
      <div className="w-[480px]">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof TimelineRow>;

export const Default: Story = {};
export const Failed: Story = { args: { failed: "failed yesterday 03:30", onClick: () => {} } };
