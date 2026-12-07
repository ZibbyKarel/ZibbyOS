import type { Meta, StoryObj } from "@storybook/react";
import { Button } from "../Button/Button";
import {
  ZibbySessionBreadcrumb,
  ZibbySessionContext,
  ZibbySessionPanel,
  ZibbySessionSection,
  ZibbySubagentGroup,
  ZibbySubagentRow,
} from "./ZibbySessionPanel";

const meta: Meta<typeof ZibbySessionPanel> = {
  title: "DesignSystem/ZibbySessionPanel",
  component: ZibbySessionPanel,
  decorators: [
    (Story) => (
      <div className="h-[720px] w-[336px]">
        <Story />
      </div>
    ),
  ],
};
export default meta;

type Story = StoryObj<typeof ZibbySessionPanel>;

const agents = (
  <ZibbySessionSection count="2 running" id="agents" label="Subagents">
    <ZibbySubagentGroup
      live
      elapsed="2:14"
      icon="run"
      meta="phase 3/5"
      title="Delivery"
      tone="working"
    >
      <ZibbySubagentRow dim elapsed="1:29" meta="2 done" name="✓ architect, plan" tone="done" />
      <ZibbySubagentRow
        active
        live
        elapsed="0:45"
        meta="sonnet"
        name="coder"
        onSelect={() => undefined}
        tone="working"
      />
      <ZibbySubagentRow dim elapsed="—" meta="queued" name="review, docs" tone="idle" />
    </ZibbySubagentGroup>
  </ZibbySessionSection>
);

export const Active: Story = {
  args: {
    title: "Session",
    summary: "3 agents · 4 pinned",
    onHide: () => undefined,
    children: (
      <>
        {agents}
        <ZibbySessionSection count="4" hint="⌘1–4" id="pinned" label="Pinned">
          <Button intent="secondary">Pinned card slot</Button>
        </ZibbySessionSection>
      </>
    ),
    footer: (
      <ZibbySessionContext caption="Context" detail="/ 200k · 64 %" fill={0.64} value="128k" />
    ),
  },
};

export const IdleWarn: Story = {
  args: {
    title: "Session",
    summary: "4 pinned",
    onHide: () => undefined,
    children: (
      <>
        <ZibbySessionSection defaultCollapsed count="5 done" id="agents" label="Subagents" />
        <ZibbySessionSection count="4" id="pinned" label="Pinned" />
      </>
    ),
    footer: (
      <ZibbySessionContext
        warn
        action={
          <Button intent="secondary" size="sm">
            Compact
          </Button>
        }
        caption="Context"
        detail="/ 200k · 86 %"
        fill={0.86}
        value="172k"
      />
    ),
  },
};

export const Breadcrumb: StoryObj<typeof ZibbySessionBreadcrumb> = {
  render: () => (
    <ZibbySessionBreadcrumb
      current="Delivery run"
      onBack={() => undefined}
      onNext={() => undefined}
      onPrev={() => undefined}
      position={{ index: 1, total: 4 }}
      trail={["Pinned"]}
    />
  ),
};
