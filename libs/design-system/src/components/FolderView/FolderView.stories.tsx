import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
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

/** Selection, ⌘C / ⌘X / ⌘V, F2 inline rename, right-click menu and draggable entries. */
export const Interactive: Story = {
  render: () => {
    const [entries, setEntries] = useState(ENTRIES);
    const [selected, setSelected] = useState<string[]>([]);
    const [cut, setCut] = useState<string[]>([]);
    const [renaming, setRenaming] = useState<string | null>(null);
    return (
      <div className="max-w-xl">
        <FolderView
          cut={cut}
          entries={entries}
          menuItems={(key) =>
            key
              ? [
                  { id: "rename", label: "Rename", icon: "edit", shortcut: "F2" },
                  { id: "cut", label: "Cut", icon: "scissors", shortcut: "⌘X" },
                  { id: "copy", label: "Copy", icon: "copy", shortcut: "⌘C" },
                ]
              : [{ id: "paste", label: "Paste", icon: "clipboard", shortcut: "⌘V", disabled: true }]
          }
          onCopy={() => setCut([])}
          onCut={() => setCut(selected)}
          onEntryDragStart={(keys, dataTransfer) =>
            dataTransfer.setData("text/plain", keys.join("\n"))
          }
          onMenuSelect={(id, key) => {
            if (id === "rename" && key) setRenaming(key);
            if (id === "cut") setCut(selected);
          }}
          onOpen={() => undefined}
          onRename={(key, name) => {
            setEntries((all) => all.map((e) => (e.key === key ? { ...e, name } : e)));
            setRenaming(null);
          }}
          onRenameCancel={() => setRenaming(null)}
          onRenameRequest={setRenaming}
          onSelectionChange={setSelected}
          renamingKey={renaming}
          selected={selected}
          view="list"
        />
      </div>
    );
  },
};
