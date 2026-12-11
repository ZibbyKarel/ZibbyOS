import type { Meta, StoryObj } from "@storybook/react";
import { Button } from "../Button/Button";
import { RowRevealActions, RowRevealGroup } from "./RowReveal";

const meta: Meta<typeof RowRevealActions> = {
  title: "DesignSystem/RowReveal",
  component: RowRevealActions,
};
export default meta;

type Story = StoryObj<typeof RowRevealActions>;

const row = (label: string, always = false) => (
  <RowRevealGroup>
    <div className="flex items-center justify-between gap-4 border-b border-line px-4 py-3">
      <span>{label}</span>
      <RowRevealActions always={always}>
        <Button intent="ghost" size="sm">
          Review
        </Button>
      </RowRevealActions>
    </div>
  </RowRevealGroup>
);

/** Hover or tab into a row to reveal its action; the selected row keeps it visible. */
export const Overview: Story = {
  render: () => (
    <div className="flex max-w-[520px] flex-col p-8">
      {row("Hover me")}
      {row("Selected row", true)}
      {row("Tab into me")}
    </div>
  ),
};
