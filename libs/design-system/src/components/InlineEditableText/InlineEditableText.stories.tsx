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
  args: { ariaLabel: "Name", value: "Acme Freight", onSave: () => {} },
};
export default meta;
type Story = StoryObj<typeof InlineEditableText>;

/** Inherits the surrounding typography: 42px / 26px headings, a lede, a mono cell. */
export const Overview: Story = {
  render: () => (
    <div className="flex flex-col gap-6">
      <h1 className="m-0 text-[42px] leading-[1.05] font-medium tracking-[-0.045em]">
        <Stateful required ariaLabel="Name" onSave={() => {}} value="Acme Freight" />
      </h1>
      <h1 className="m-0 text-[26px] font-semibold tracking-[-0.03em]">
        <Stateful required ariaLabel="Name" onSave={() => {}} value="Platform" />
      </h1>
      <p className="m-0 max-w-[620px] text-[14px] leading-[1.5] text-ink-2">
        <Stateful
          multiline
          ariaLabel="Description"
          onSave={() => {}}
          placeholder="Add a description…"
          value=""
        />
      </p>
      <Stateful mono multiline ariaLabel="Checks" onSave={() => {}} value={"lint\ntypecheck"} />
      <Stateful disabled ariaLabel="Cap" onSave={() => {}} placeholder="—" value="" />
    </div>
  ),
};

export const Playground: Story = { render: (args) => <Stateful {...args} /> };
