import type { Meta, StoryObj } from "@storybook/react";
import { EntityLogo } from "../EntityHeader/EntityHeader";
import { IconTile } from "../IconTile/IconTile";
import { LogoUpload } from "./LogoUpload";

const logo =
  "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><rect width='10' height='10' fill='%23f5a524'/></svg>";

const meta: Meta<typeof LogoUpload> = {
  title: "DesignSystem/LogoUpload",
  component: LogoUpload,
  args: { fallback: "AC", changeLabel: "Change logo", removeLabel: "Remove", onSelect: () => {} },
};
export default meta;
type Story = StoryObj<typeof LogoUpload>;

/** Default 96px tile, then children mode wrapping each detail-page mark (radius follows it). */
export const Overview: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-10">
      <LogoUpload changeLabel="Change logo" fallback="AC" onSelect={() => {}} />
      <LogoUpload
        changeLabel="Edit"
        onRemove={() => {}}
        onSelect={() => {}}
        radius="logo"
        removeLabel="Remove"
        src={logo}
      >
        <EntityLogo initials="AC" src={logo} />
      </LogoUpload>
      <LogoUpload
        changeLabel="Edit"
        onRemove={() => {}}
        onSelect={() => {}}
        radius="full"
        removeLabel="Remove"
        src={logo}
      >
        <IconTile glyph="users" shape="circle" size="lg" src={logo} />
      </LogoUpload>
      <LogoUpload changeLabel="Edit" onSelect={() => {}} radius="sm">
        <IconTile glyph="grid" size="lg" />
      </LogoUpload>
    </div>
  ),
};

export const Playground: Story = {};
