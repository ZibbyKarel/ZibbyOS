import type { Meta, StoryObj } from "@storybook/react";
import { ZibbyArtifactRail } from "./ZibbyArtifactRail";

const meta: Meta<typeof ZibbyArtifactRail> = {
  title: "DesignSystem/ZibbyArtifactRail",
  component: ZibbyArtifactRail,
};
export default meta;

type Story = StoryObj<typeof ZibbyArtifactRail>;

export const Playground: Story = {
  args: {
    label: "Artefakty",
    items: [
      { id: "1", label: "Plán releasu", caption: "Canvas", icon: "layout", onSelect: () => {} },
      {
        id: "2",
        label: "notes.md",
        caption: "Soubor",
        icon: "file",
        onSelect: () => {},
        active: true,
      },
      { id: "3", label: "example.com", caption: "Web", icon: "globe", onSelect: () => {} },
    ],
  },
  render: (args) => (
    <div className="h-[320px] w-[220px]">
      <ZibbyArtifactRail {...args} />
    </div>
  ),
};
