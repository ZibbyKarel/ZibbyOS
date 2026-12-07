import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { InlineEditableText, type InlineEditableTextProps } from "./InlineEditableText";

function Stateful(props: InlineEditableTextProps) {
  const [value, setValue] = useState(props.value);
  return <InlineEditableText {...props} onSave={setValue} value={value} />;
}

const meta: Meta<typeof InlineEditableText> = {
  title: "DesignSystem/InlineEditableText",
  component: InlineEditableText,
  render: (args) => <Stateful {...args} />,
  args: { ariaLabel: "Name", value: "Acme Freight", onSave: () => {} },
};
export default meta;
type Story = StoryObj<typeof InlineEditableText>;

export const Default: Story = {};

/** Inherits the heading typography — the input keeps the 42px title look. */
export const InHeading: Story = {
  render: (args) => (
    <h1 className="m-0 text-[42px] leading-[1.05] font-medium tracking-[-0.045em]">
      <Stateful {...args} />
    </h1>
  ),
  args: { required: true },
};

export const EmptyWithPlaceholder: Story = {
  args: { ariaLabel: "Description", value: "", placeholder: "Add a description…" },
};

export const Multiline: Story = {
  args: { ariaLabel: "Checks", value: "lint\ntypecheck", multiline: true, mono: true },
};

export const Disabled: Story = { args: { disabled: true } };
