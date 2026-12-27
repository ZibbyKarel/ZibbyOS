import type { Meta, StoryObj } from "@storybook/react";
import { AppFrame } from "./AppFrame";
import { Alert } from "../Alert/Alert";
import { AppHeader } from "../AppHeader/AppHeader";
import { ChatDock } from "../ChatDock/ChatDock";
import { SubNav } from "../SubNav/SubNav";
import { Tab, TabList, Tabs } from "../Tabs/Tabs";
import { Typography } from "../Typography/Typography";

const header = (
  <AppHeader
    homeHref="/org"
    nav={
      <Tabs value="org" variant="mono">
        <TabList>
          <Tab value="org">Org</Tab>
          <Tab value="work">Work</Tab>
          <Tab value="activity">Activity</Tab>
        </TabList>
      </Tabs>
    }
    onSearchClick={() => {}}
  />
);

const subnav = (
  <SubNav
    items={[
      { href: "/dev/overview", label: "Overview", active: true },
      { href: "/dev/team", label: "Team" },
      { href: "/dev/workflows", label: "Workflows" },
    ]}
  />
);

const rail = <div className="h-full w-[50px] border-r border-line-2 bg-background" />;

const composer = (
  <input
    aria-label="Message"
    className="h-8 w-full border border-line-2 bg-background px-2.5 text-[13px] outline-none"
    placeholder="Ask Zibby…"
  />
);

const meta: Meta<typeof AppFrame> = {
  title: "DesignSystem/AppFrame",
  component: AppFrame,
  parameters: { backgrounds: { default: "velin" }, layout: "fullscreen" },
};
export default meta;

type Story = StoryObj<typeof AppFrame>;

export const Overview: Story = {
  render: () => (
    <div className="h-[720px] w-full">
      <AppFrame dock={<ChatDock composer={composer} />} header={header} rail={rail} subnav={subnav}>
        <div className="p-6">
          <Typography type="h2">Department: Dev</Typography>
        </div>
      </AppFrame>
    </div>
  ),
};

export const Playground: Story = {
  render: () => (
    <div className="h-[720px] w-full">
      <AppFrame dock={<ChatDock composer={composer} />} header={header} rail={rail} subnav={subnav}>
        <div className="p-6">
          <Typography type="h2">Department: Dev</Typography>
        </div>
      </AppFrame>
    </div>
  ),
};

export const FullBleed: Story = {
  render: () => (
    <div className="h-[720px] w-full">
      <AppFrame fullBleed header={header} rail={rail} subnav={subnav}>
        <div className="h-full bg-panel-2 p-6">
          <Typography type="h2">Full-bleed canvas</Typography>
        </div>
      </AppFrame>
    </div>
  ),
};

/** Remote mode (todo-40): a thin top stripe marks that this UI drives another machine. */
export const RemoteStripe: Story = {
  render: () => (
    <div className="h-[720px] w-full">
      <AppFrame stripe header={header} rail={rail} subnav={subnav}>
        <div className="p-6">
          <Typography type="h2">Department: Dev</Typography>
        </div>
      </AppFrame>
    </div>
  ),
};

/** An app-wide warning in its own row above the page. */
export const Notice: Story = {
  render: () => (
    <div className="h-[720px] w-full">
      <AppFrame
        header={header}
        notice={<Alert severity="warn" title="The API is not responding" />}
        rail={rail}
        subnav={subnav}
      >
        <div className="p-6">
          <Typography type="h2">Department: Dev</Typography>
        </div>
      </AppFrame>
    </div>
  ),
};
