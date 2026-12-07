import type { Meta, StoryObj } from "@storybook/react";
import { Avatar } from "../Avatar/Avatar";
import { ZibbyOrb } from "../ZibbyOrb/ZibbyOrb";
import {
  ZibbySection,
  ZibbySectionCompanyButton,
  ZibbySectionOrbButton,
  ZibbySectionStatusButton,
} from "./ZibbySection";

const meta: Meta<typeof ZibbySection> = {
  title: "DesignSystem/ZibbySection",
  component: ZibbySection,
};
export default meta;

export const Statuses: StoryObj<typeof ZibbySection> = {
  render: () => (
    <div className="flex items-center gap-4 p-6 text-ink">
      {(
        [
          ["run", "think", "Running"],
          ["auto", "speak", "Auto"],
          ["paused", "sleep", "Paused"],
        ] as const
      ).map(([status, orb, label]) => (
        <ZibbySection ariaLabel="Zibby" key={status} status={status}>
          <ZibbySectionOrbButton aria-label="Ask Zibby" orb={<ZibbyOrb size={20} state={orb} />}>
            Zibby
          </ZibbySectionOrbButton>
          <ZibbySectionStatusButton aria-label={label} label={label} />
        </ZibbySection>
      ))}
    </div>
  ),
};

export const WithCompany: StoryObj<typeof ZibbySection> = {
  render: () => (
    <div className="flex items-center gap-4 p-6 text-ink">
      {[true, false].map((withLabel) => (
        <ZibbySection ariaLabel="Zibby" key={String(withLabel)} status="run">
          <ZibbySectionOrbButton aria-label="Ask Zibby" orb={<ZibbyOrb size={20} state="think" />}>
            Zibby
          </ZibbySectionOrbButton>
          <ZibbySectionStatusButton aria-label="Running" label="Running" />
          <ZibbySectionCompanyButton
            aria-label="Active company: Acme"
            label={withLabel ? "Acme" : undefined}
            logo={<Avatar name="Acme" size="sm" />}
          />
        </ZibbySection>
      ))}
    </div>
  ),
};
