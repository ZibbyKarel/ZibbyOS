import type { Meta, StoryObj } from "@storybook/react";
import { ZibbyPanelHeader } from "./ZibbyPanelHeader";

const meta: Meta<typeof ZibbyPanelHeader> = {
  title: "DesignSystem/ZibbyPanelHeader",
  component: ZibbyPanelHeader,
};
export default meta;

type Story = StoryObj<typeof ZibbyPanelHeader>;

export const Overview: Story = {
  render: () => (
    <div className="flex w-[560px] flex-col gap-6 bg-panel">
      <ZibbyPanelHeader
        icon="flow"
        id="delivery_1796631036088"
        kind="Workflow · Delivery"
        meta={<span>DEV · cms4 · opencode</span>}
        onClose={() => {}}
        onToggleFull={() => {}}
        title="Oprava XSS v tooltipu statistických grafů"
      />
      <ZibbyPanelHeader
        full
        icon="globe"
        kind="Browser"
        onClose={() => {}}
        onToggleFull={() => {}}
        title="Example"
      />
    </div>
  ),
};
