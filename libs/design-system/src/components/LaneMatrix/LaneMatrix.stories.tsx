import type { Meta, StoryObj } from "@storybook/react";
import { Button } from "../Button/Button";
import { LaneCell } from "../LaneCell/LaneCell";
import { LaneChip } from "../LaneChip/LaneChip";
import { LaneHead, LaneMatrix } from "./LaneMatrix";

const meta: Meta<typeof LaneMatrix> = { title: "DesignSystem/LaneMatrix", component: LaneMatrix };
export default meta;

export const Default: StoryObj<typeof LaneMatrix> = {
  render: () => (
    <div className="text-ink">
      <LaneMatrix
        columns={[
          { key: "s", header: <LaneHead meaning="Waits for approval" title="Semi" tone="semi" /> },
          { key: "a", header: <LaneHead meaning="Does and reports" title="Auto" tone="auto" /> },
        ]}
        rowHeader="Company / team"
        rows={[
          {
            key: "acme",
            header: "Acme",
            cells: [
              <LaneCell key="s" role="group">
                <LaneChip own pressed tone="semi">
                  Review
                </LaneChip>
              </LaneCell>,
              <LaneCell capped key="a" role="group">
                <LaneChip pressed={false} tone="auto">
                  CI
                </LaneChip>
              </LaneCell>,
            ],
          },
          {
            key: "team",
            header: "Platform",
            nested: true,
            cells: [<LaneCell key="s" />, <LaneCell key="a" />],
          },
        ]}
      />
    </div>
  ),
};

/** Nested rows hang on one rail from the parent; a control row ends the list. */
export const Tree: StoryObj<typeof LaneMatrix> = {
  render: () => (
    <div className="text-ink">
      <LaneMatrix
        columns={[
          { key: "s", header: <LaneHead title="Semi" tone="semi" /> },
          { key: "a", header: <LaneHead title="Auto" tone="auto" /> },
        ]}
        rowHeader="Company / team"
        rows={[
          { key: "acme", header: "Acme", cells: [<LaneCell key="s" />, <LaneCell key="a" />] },
          {
            key: "platform",
            header: "Platform",
            nested: true,
            cells: [<LaneCell key="s" />, <LaneCell key="a" />],
          },
          {
            key: "web",
            header: "Web",
            nested: true,
            cells: [<LaneCell key="s" />, <LaneCell key="a" />],
          },
          {
            key: "acme-more",
            kind: "control",
            header: (
              <Button icon="chevron" intent="ghost" size="sm">
                Collapse
              </Button>
            ),
          },
          { key: "solo", header: "Solo", cells: [<LaneCell key="s" />, <LaneCell key="a" />] },
          {
            key: "solo-team",
            header: "Ops",
            nested: true,
            nestedLast: true,
            cells: [<LaneCell key="s" />, <LaneCell key="a" />],
          },
        ]}
      />
    </div>
  ),
};
