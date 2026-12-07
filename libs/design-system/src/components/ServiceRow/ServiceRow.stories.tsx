import type { Meta, StoryObj } from "@storybook/react";
import { HealthStrip, ServiceRow } from "./ServiceRow";

const meta: Meta<typeof ServiceRow> = {
  title: "DesignSystem/ServiceRow",
  component: ServiceRow,
  args: { logo: "GH", name: "GitHub", status: "Connected", onClick: () => {} },
  decorators: [
    (Story) => (
      <div className="w-80">
        <HealthStrip label="1 connected, 1 disconnected" segments={[true, false]} />
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof ServiceRow>;

export const Connected: Story = {};
export const Disconnected: Story = {
  args: {
    attention: true,
    status: "Disconnected",
    action: <button type="button">Sign in</button>,
    onClick: undefined,
  },
};
