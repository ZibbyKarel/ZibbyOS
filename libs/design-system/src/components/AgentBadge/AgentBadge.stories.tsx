import type { Meta, StoryObj } from "@storybook/react";
import { AgentBadge } from "./AgentBadge";

const meta: Meta<typeof AgentBadge> = {
  title: "DesignSystem/AgentBadge",
  component: AgentBadge,
  parameters: { backgrounds: { default: "velin" } },
  args: { glyph: "code", label: "Frontend developer", state: "working" },
  argTypes: {
    state: {
      control: "select",
      options: [undefined, "thinking", "working", "blocked", "wait", "done", "error", "idle"],
    },
    size: { control: "inline-radio", options: ["xs", "sm", "md", "lg", "xl"] },
  },
};
export default meta;

type Story = StoryObj<typeof AgentBadge>;

export const Overview: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <AgentBadge pulse glyph="atom" label="Frontend developer" state="working" />
      <AgentBadge glyph="spark" label="Architect" state="thinking" />
      <AgentBadge glyph="spark" label="Illustrator" state="done" />
      <AgentBadge pulse glyph="lock" label="Security auditor" state="blocked" />
      <AgentBadge glyph="code" label="Coder" state="error" />
      <AgentBadge glyph="bot" label="Tester" state="idle" />
      <AgentBadge label="Unknown agent" />
      <div className="flex items-center gap-3">
        {(["xs", "sm", "md", "lg", "xl"] as const).map((size) => (
          <AgentBadge glyph="atom" key={size} size={size} state="working" />
        ))}
      </div>
    </div>
  ),
};

export const Playground: Story = {};
