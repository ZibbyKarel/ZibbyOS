import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { Button } from "../Button/Button";
import { CascadeLegend } from "../CascadeLegend/CascadeLegend";
import type { AutonomyLevel } from "../AutonomyLevelLabel/AutonomyLevelLabel";
import { type CascadeColumn, type CascadeGroup, CascadeMatrix } from "./CascadeMatrix";

const meta: Meta<typeof CascadeMatrix> = {
  title: "DesignSystem/CascadeMatrix",
  component: CascadeMatrix,
  parameters: { layout: "fullscreen" },
};
export default meta;

const noop = () => {};
const frame = (children: React.ReactNode) => (
  <div className="min-h-[420px] bg-bg p-6 pr-10 text-ink">{children}</div>
);

const projectColumns: CascadeColumn[] = [
  {
    key: "root",
    type: "Everywhere",
    name: "base",
    onSelect: noop,
    selectAriaLabel: "Open base",
    picker: {
      title: "Pick company",
      ariaLabel: "Companies",
      items: [{ key: "corp", label: "ZibbyCorp", meta: "2 own", current: true, onSelect: noop }],
    },
  },
  {
    key: "corp",
    type: "company",
    name: "ZibbyCorp",
    onSelect: noop,
    selectAriaLabel: "Open ZibbyCorp",
  },
  { key: "fe", type: "team", name: "Frontend", onSelect: noop, selectAriaLabel: "Open Frontend" },
  { key: "os", type: "project", name: "ZibbyOS", current: true },
];

const projectGroups: CascadeGroup[] = [
  {
    key: "git",
    label: "Git and code",
    rows: [
      {
        key: "push",
        label: "Push to branch",
        result: "semi",
        onPick: noop,
        cells: [
          {
            value: "semi",
            outLevel: "auto",
            struck: true,
            editable: true,
            ariaLabel: "Push, base",
            menuHeader: "Changes base for everything",
          },
          {
            inLevel: "semi",
            outLevel: "semi",
            editable: true,
            ariaLabel: "Push, ZibbyCorp",
            menuHeader: "Changes company ZibbyCorp and everything below",
            inheritLabel: "Inherit · base: Semi-auto",
          },
          {
            value: "auto",
            inLevel: "semi",
            outLevel: "auto",
            struck: true,
            editable: true,
            ariaLabel: "Push, Frontend",
            menuHeader: "Changes team Frontend and everything below",
            inheritLabel: "Inherit · company: Semi-auto",
          },
          {
            value: "semi",
            inLevel: "auto",
            outLevel: "semi",
            editable: true,
            ariaLabel: "Push, ZibbyOS",
            inheritLabel: "Inherit · team: Auto",
          },
        ],
      },
      {
        key: "pr",
        label: "Open pull request",
        result: "auto",
        onPick: noop,
        cells: [
          {
            value: "manual",
            outLevel: "manual",
            struck: true,
            editable: true,
            ariaLabel: "PR, base",
          },
          {
            inLevel: "manual",
            outLevel: "manual",
            editable: true,
            ariaLabel: "PR, ZibbyCorp",
            inheritLabel: "Inherit · base: Manual",
          },
          {
            value: "auto",
            inLevel: "manual",
            outLevel: "auto",
            struck: true,
            editable: true,
            ariaLabel: "PR, Frontend",
          },
          {
            inLevel: "auto",
            outLevel: "auto",
            editable: true,
            ariaLabel: "PR, ZibbyOS",
            inheritLabel: "Inherit · team: Auto",
          },
        ],
      },
      {
        key: "merge",
        label: "Merge",
        lockedHint: "Locked: never above Semi-auto",
        result: "semi",
        cells: [
          { value: "semi", outLevel: "semi", struck: true, ariaLabel: "Merge, base" },
          { inLevel: "semi", outLevel: "semi", ariaLabel: "Merge, ZibbyCorp" },
          { inLevel: "semi", outLevel: "semi", ariaLabel: "Merge, Frontend" },
          { inLevel: "semi", outLevel: "semi", ariaLabel: "Merge, ZibbyOS" },
        ],
      },
    ],
  },
];

function ProjectMatrix() {
  return (
    <CascadeMatrix
      ariaLabel="Autonomy levels"
      columns={projectColumns}
      firstHead={{ small: "Action", label: "25 actions" }}
      groups={projectGroups}
      result={{ small: "Applies", label: "result" }}
    />
  );
}

export const ProjectScope: StoryObj<typeof CascadeMatrix> = {
  render: () => frame(<ProjectMatrix />),
};

export const RootOnly: StoryObj<typeof CascadeMatrix> = {
  render: () =>
    frame(
      <CascadeMatrix
        ariaLabel="Autonomy levels, base"
        columns={[{ key: "root", type: "Everywhere", name: "base", current: true }]}
        firstHead={{ small: "Action", label: "25 actions" }}
        groups={[
          {
            key: "git",
            label: "Git and code",
            rows: [
              {
                key: "push",
                label: "Push to branch",
                onPick: noop,
                cells: [{ value: "semi", editable: true, ariaLabel: "Push, base" }],
              },
              {
                key: "pr",
                label: "Open pull request",
                onPick: noop,
                cells: [{ editable: true, ariaLabel: "PR, base" }],
              },
            ],
          },
        ]}
      />,
    ),
};

export const BranchesTable: StoryObj<typeof CascadeMatrix> = {
  render: () => {
    const [levels, setLevels] = useState<Record<string, AutonomyLevel>>({
      main: "manual",
      "release/*": "semi",
    });
    return frame(
      <CascadeMatrix
        ariaLabel="Push to branches"
        columns={[{ key: "level", type: "", name: "", current: true }]}
        footer={
          <div className="flex gap-1.5 px-4 py-2.5">
            <input
              aria-label="Branch pattern"
              className="h-[30px] max-w-60 min-w-0 flex-1 rounded-lg border border-line-2 bg-bg px-2.5 font-mono text-[12px] text-ink outline-none focus:border-ink-3"
              placeholder="release/*"
            />
            <Button size="sm">Add branch</Button>
          </div>
        }
        groups={[
          {
            key: "branches",
            label: "Push to branches",
            rows: Object.entries(levels).map(([name, level]) => ({
              key: name,
              label: <span className="font-mono text-[12.5px]">{name}</span>,
              onPick: (_col, next) => next && setLevels((cur) => ({ ...cur, [name]: next })),
              trailing: (
                <button
                  aria-label={`Remove branch ${name}`}
                  className="grid size-[22px] cursor-pointer place-items-center rounded-[7px] text-ink-3 hover:bg-raised hover:text-ink"
                  type="button"
                >
                  ×
                </button>
              ),
              cells: [{ value: level, editable: true, ariaLabel: `Level for ${name}` }],
            })),
          },
        ]}
        labelWidth={260}
      />,
    );
  },
};

export const WithLegend: StoryObj<typeof CascadeMatrix> = {
  render: () => (
    <div className="flex bg-bg">
      <div className="w-[270px] border-r border-line bg-panel">
        <CascadeLegend />
      </div>
      <div className="min-w-0 flex-1">
        <ProjectMatrix />
      </div>
    </div>
  ),
};
