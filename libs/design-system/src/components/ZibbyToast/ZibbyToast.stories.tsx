import type { Meta, StoryObj } from "@storybook/react";
import { ZibbyToast } from "./ZibbyToast";

const meta: Meta<typeof ZibbyToast> = {
  title: "DesignSystem/ZibbyToast",
  component: ZibbyToast,
};
export default meta;

type Story = StoryObj<typeof ZibbyToast>;

export const Overview: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-4">
      <ZibbyToast actionLabel="Undo" message="Conversation deleted" />
      <ZibbyToast actionLabel="Undo" message="Conversation cleared" />
      <ZibbyToast message="Renamed" />
      <ZibbyToast
        closeLabel="Close"
        durationMs={5000}
        message="Note saved"
        onClose={() => {}}
        tone="ok"
      />
      <ZibbyToast closeLabel="Close" message="Update available" onClose={() => {}} tone="info" />
      <ZibbyToast
        actionLabel="Retry"
        closeLabel="Close"
        durationMs={10000}
        message="The action failed and nothing was saved. Please try again."
        onClose={() => {}}
        tone="error"
      />
    </div>
  ),
};

export const Playground: Story = {
  args: { message: "Conversation deleted", actionLabel: "Undo" },
};
