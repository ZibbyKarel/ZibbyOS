import type { Meta, StoryObj } from "@storybook/react";
import { ZibbyPresence } from "./ZibbyPresence";

const meta: Meta<typeof ZibbyPresence> = {
  title: "DesignSystem/ZibbyPresence",
  component: ZibbyPresence,
  argTypes: {
    tone: {
      control: "select",
      options: ["working", "thinking", "blocked", "error", "done", "idle"],
    },
  },
};
export default meta;

type Story = StoryObj<typeof ZibbyPresence>;

export const Overview: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-4">
      <ZibbyPresence
        live
        elapsed="2:14"
        onRename={() => undefined}
        status="Working · Delivery phase 3/5"
        title="@Delivery let's process this issue"
        tone="working"
      />
      <ZibbyPresence elapsed="0:07" status="Thinking…" title="Morning briefing" tone="thinking" />
      <ZibbyPresence live status="Waiting for you" title="CI triage" tone="blocked" />
      <ZibbyPresence status="Done" title="Release notes" tone="done" />
      <ZibbyPresence status="Something went wrong" title="Deploy" tone="error" />
      <ZibbyPresence status="Here for you" title="New chat" tone="idle" />
    </div>
  ),
};

export const Playground: Story = {
  args: {
    title: "Morning briefing",
    status: "Thinking…",
    elapsed: "0:42",
    tone: "thinking",
    live: false,
    onRename: () => undefined,
  },
};

export const WithSubtitle: Story = {
  args: { ...Playground.args, subtitle: "3f9a1c2e…" },
};
