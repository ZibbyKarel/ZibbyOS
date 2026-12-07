import type { Meta, StoryObj } from "@storybook/react";
import { ZibbyQueue, ZibbyQueueRow } from "./ZibbyQueue";

const meta: Meta<typeof ZibbyQueue> = {
  title: "Zibby/ZibbyQueue",
  component: ZibbyQueue,
  tags: ["autodocs"],
};
export default meta;
type Story = StoryObj<typeof ZibbyQueue>;

export const Default: Story = {
  render: () => (
    <div className="w-[640px]">
      <ZibbyQueue header="Queue · 2" label="Queued messages">
        <ZibbyQueueRow index={1}>Then check the failing CI run</ZibbyQueueRow>
        <ZibbyQueueRow index={2}>And summarise it for the stand-up</ZibbyQueueRow>
      </ZibbyQueue>
    </div>
  ),
};

export const Held: Story = {
  render: () => (
    <div className="w-[640px]">
      <ZibbyQueue header="Queue held · 1" label="Queued messages">
        <ZibbyQueueRow held index={1} status="Held until you resume">
          Then check the failing CI run
        </ZibbyQueueRow>
      </ZibbyQueue>
    </div>
  ),
};
