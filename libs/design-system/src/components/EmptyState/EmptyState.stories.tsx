import type { Meta, StoryObj } from "@storybook/react";
import { Button } from "../Button/Button";
import { EmptyState } from "./EmptyState";

const meta: Meta<typeof EmptyState> = {
  title: "DesignSystem/EmptyState",
  component: EmptyState,
  args: {},
};
export default meta;

type Story = StoryObj<typeof EmptyState>;

export const Overview: Story = {
  render: () => (
    <div className="flex max-w-md flex-col gap-8 p-8">
      <EmptyState title="Nothing matches yet." />
      <EmptyState body="New events appear here as they stream in." title="The queue is empty." />
      <EmptyState
        action={<Button intent="primary">New task</Button>}
        body="Hand the first piece of work to the company."
        icon="spark"
        title="No tasks yet"
      />
      <EmptyState
        action={<Button intent="primary">Retry</Button>}
        body="The API did not answer. Your data is fine."
        icon="warn"
        title="Could not load"
        tone="error"
      />
      <EmptyState size="inline" title="Nothing here yet." />
      <EmptyState
        action={
          <Button intent="ghost" size="sm">
            Retry
          </Button>
        }
        size="inline"
        title="Could not load."
        tone="error"
      />
      <EmptyState size="inline" title="Loading…" tone="busy" />
    </div>
  ),
};

export const Playground: Story = {
  args: { title: "No tasks match these filters.", size: "page", tone: "neutral" },
  argTypes: {
    size: { control: "radio", options: ["page", "inline"] },
    tone: { control: "radio", options: ["neutral", "error", "busy"] },
  },
};
