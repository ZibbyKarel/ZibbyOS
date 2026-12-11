import type { Meta, StoryObj } from "@storybook/react";
import { Button } from "../Button/Button";
import { NoticeRow } from "./NoticeRow";

const meta: Meta<typeof NoticeRow> = {
  title: "DesignSystem/NoticeRow",
  component: NoticeRow,
  args: { tone: "bad", icon: "warn", title: "Nightly import failed", meta: "Dev · 2 h" },
  argTypes: { tone: { control: "radio", options: ["warn", "bad", "run"] } },
};
export default meta;

type Story = StoryObj<typeof NoticeRow>;

export const Overview: Story = {
  render: () => (
    <div className="max-w-md">
      <NoticeRow
        icon="lock"
        meta="Open the integration and renew it."
        title="GitHub — token expires in 5 days"
        tone="warn"
      />
      <NoticeRow
        metaError
        actions={
          <Button intent="ghost" size="sm">
            Analyse
          </Button>
        }
        icon="warn"
        meta="Analysis already running"
        title="Shop — unreachable since 09:12"
        tone="bad"
      />
      <NoticeRow
        icon="warn"
        meta="Dev · 2 h"
        title="Nightly import failed"
        tone="bad"
        trailing={<Button aria-label="Mark as read" icon="check" intent="ghost" size="sm" />}
      />
    </div>
  ),
};

export const Playground: Story = {};
