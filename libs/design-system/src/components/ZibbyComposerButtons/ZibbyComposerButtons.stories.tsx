import type { Meta, StoryObj } from "@storybook/react";
import { ZibbySendButton, ZibbyStopButton } from "./ZibbyComposerButtons";

const meta: Meta = { title: "Zibby/ZibbyComposerButtons", tags: ["autodocs"] };
export default meta;
type Story = StoryObj;

export const Buttons: Story = {
  render: () => (
    <div className="flex items-center gap-3 p-3">
      <ZibbyStopButton kbd="Esc" label="Stop the running turn">
        Stop
      </ZibbyStopButton>
      <ZibbySendButton label="Send" />
      <ZibbySendButton disabled label="Send" />
    </div>
  ),
};
