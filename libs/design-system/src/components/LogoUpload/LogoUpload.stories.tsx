import type { Meta, StoryObj } from "@storybook/react";
import { EntityLogo } from "../EntityHeader/EntityHeader";
import { IconTile } from "../IconTile/IconTile";
import { LogoUpload } from "./LogoUpload";

const meta: Meta<typeof LogoUpload> = {
  title: "DesignSystem/LogoUpload",
  component: LogoUpload,
  args: { fallback: "AC", changeLabel: "Change logo", removeLabel: "Remove", onSelect: () => {} },
};
export default meta;
export const Default: StoryObj<typeof LogoUpload> = {};

/** Children mode: wraps the page's own mark; the overlay radius follows it. */
export const WrapsEntityLogo: StoryObj<typeof LogoUpload> = {
  args: {
    changeLabel: "Edit",
    radius: "logo",
    onRemove: () => {},
    src: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><rect width='10' height='10' fill='%23f5a524'/></svg>",
    children: (
      <EntityLogo
        initials="AC"
        src="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><rect width='10' height='10' fill='%23f5a524'/></svg>"
      />
    ),
  },
};

export const WrapsCircleTile: StoryObj<typeof LogoUpload> = {
  args: {
    changeLabel: "Edit",
    radius: "full",
    children: <IconTile glyph="users" shape="circle" size="xl" />,
  },
};
