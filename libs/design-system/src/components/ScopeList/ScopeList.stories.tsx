import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { ScopeList } from "./ScopeList";

const meta: Meta<typeof ScopeList> = { title: "DesignSystem/ScopeList", component: ScopeList };
export default meta;

const items = [
  { id: "root", label: "Everywhere", type: "base", depth: 0, count: 7, countAriaLabel: "7 own" },
  { id: "corp", label: "ZibbyCorp", type: "company", depth: 1, count: 2 },
  { id: "fe", label: "Frontend", type: "team", depth: 2, count: 3 },
  { id: "os", label: "ZibbyOS", type: "project", depth: 3 },
  { id: "be", label: "Backend", type: "team", depth: 2 },
  {
    id: "other",
    label: "A very long company name that has to be truncated",
    type: "company",
    depth: 1,
  },
];

export const Overview: StoryObj<typeof ScopeList> = {
  render: () => {
    const [selected, setSelected] = useState("os");
    return (
      <div className="w-[270px] bg-panel py-2">
        <ScopeList ariaLabel="Scopes" items={items} onSelect={setSelected} selectedId={selected} />
      </div>
    );
  },
};
