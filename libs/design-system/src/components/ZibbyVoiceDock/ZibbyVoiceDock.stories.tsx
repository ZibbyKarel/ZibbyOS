import type { Meta, StoryObj } from "@storybook/react";
import { Kbd } from "../Kbd/Kbd";
import { ZibbyVoiceDock } from "./ZibbyVoiceDock";

const meta: Meta<typeof ZibbyVoiceDock> = {
  title: "DesignSystem/ZibbyVoiceDock",
  component: ZibbyVoiceDock,
  argTypes: { level: { control: { type: "range", min: 0, max: 1, step: 0.05 } } },
};
export default meta;

type Story = StoryObj<typeof ZibbyVoiceDock>;

const hints = (
  <>
    <span>
      release <Kbd>Space</Kbd> = send
    </span>
    <span>
      <Kbd>Esc</Kbd> cancel
    </span>
  </>
);

export const Overview: Story = {
  render: () => (
    <div className="flex max-w-[700px] flex-col gap-6">
      <ZibbyVoiceDock hints={hints} level={0} status="Listening · English" />
      <ZibbyVoiceDock
        final="Hand the parked Friday rebase straight to the agent,"
        hints={hints}
        interim="so I don't have to…"
        level={0.7}
        status="Listening · English"
      />
    </div>
  ),
};

export const Playground: Story = {
  args: {
    status: "Listening · English",
    final: "Hand the parked Friday rebase straight to the agent,",
    interim: "so I don't have to…",
    level: 0.5,
    hints,
  },
};
