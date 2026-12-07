import type { Meta, StoryObj } from "@storybook/react";
import { UsageBox, UsageGauge, UsageGauges } from "./UsageBlock";

const meta: Meta<typeof UsageBox> = { title: "DesignSystem/UsageBlock", component: UsageBox };
export default meta;

export const Gauges: StoryObj<typeof UsageBox> = {
  render: () => (
    <UsageBox>
      <UsageGauges>
        <UsageGauge
          forecast="Runs out in 1 h"
          label="5 h"
          pct={90}
          reset="Resets in 2 h"
          tone="hot"
        />
        <UsageGauge label="Weekly" pct={30} reset="Resets in 3 d" />
      </UsageGauges>
    </UsageBox>
  ),
};
