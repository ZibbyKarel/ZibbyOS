import type { Meta, StoryObj } from "@storybook/react";
import { FolderView, type FolderViewEntry } from "./FolderView";

const ENTRIES: FolderViewEntry[] = [
  { key: "src", name: "src", kind: "dir", modified: "2 Dec 14:02" },
  { key: "docs", name: "docs", kind: "dir", modified: "1 Dec 09:40" },
  { key: "README.md", name: "README.md", kind: "file", size: 3277, modified: "Today 10:11" },
  { key: "logo.png", name: "logo.png", kind: "file", size: 49152, modified: "28 Nov" },
  { key: "main.ts", name: "main.ts", kind: "file", size: 1126, modified: "27 Nov" },
  { key: "report.pdf", name: "report.pdf", kind: "file", size: 1468006, modified: "20 Nov" },
];

const meta: Meta<typeof FolderView> = {
  title: "DesignSystem/FolderView",
  component: FolderView,
  args: { entries: ENTRIES, view: "list", onOpen: () => undefined },
  argTypes: { view: { control: "radio", options: ["list", "icons"] } },
};
export default meta;

type Story = StoryObj<typeof FolderView>;

export const Overview: Story = {
  render: () => (
    <div className="flex max-w-xl flex-col gap-6">
      <FolderView entries={ENTRIES} onOpen={() => undefined} view="list" />
      <FolderView entries={ENTRIES} onOpen={() => undefined} view="icons" />
      <FolderView entries={[]} onOpen={() => undefined} view="list" />
    </div>
  ),
};

export const Playground: Story = {};
