import type { Meta, StoryObj } from "@storybook/react";
import { Button } from "../Button/Button";
import type { IconName } from "../../assets/icons";
import { IconTile } from "../IconTile/IconTile";
import { LaneCell } from "../LaneCell/LaneCell";
import { LaneChip } from "../LaneChip/LaneChip";
import { Row, Stack } from "../Stack/Stack";
import { Typography } from "../Typography/Typography";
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

const label = (glyph: IconName, name: string, lines: string[], action?: string) => (
  <Row align="start" gap="100">
    <IconTile glyph={glyph} size="sm" tone="neutral" />
    <Stack gap="25">
      <Typography type="label" variant="primary">
        {name}
      </Typography>
      {lines.map((line) => (
        <Typography key={line} size="xs" type="note" variant="tertiary">
          {line}
        </Typography>
      ))}
      {action && (
        <Row>
          <Button icon="retry" intent="ghost" size="sm">
            {action}
          </Button>
        </Row>
      )}
    </Stack>
  </Row>
);

const cells = (n = 1) => [
  <LaneCell key="s" role="group">
    {Array.from({ length: n }, (_, i) => (
      <LaneChip key={i} pressed={false} tone="semi">
        Review
      </LaneChip>
    ))}
  </LaneCell>,
  <LaneCell key="a" />,
];

/**
 * Nested rows hang on one rail from the parent's icon; a control row ends the list. Headers
 * are as tall as the autonomy table's (title, kind line, manual list, action), and one row has
 * taller cells than its header, so the line must stay anchored to the icons.
 */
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
          {
            key: "acme",
            header: label(
              "building",
              "Acme",
              ["Company · own settings", "Manual: CI fix, communication"],
              "Inherit all",
            ),
            cells: cells(),
          },
          {
            key: "platform",
            header: label("users", "Platform", ["Team of Acme · inherits from Acme"]),
            nested: true,
            cells: cells(14),
          },
          {
            key: "web",
            header: label("portfolio", "Web", ["Project of Acme · inherits from Acme"]),
            nested: true,
            cells: cells(),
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
          {
            key: "solo",
            header: label("building", "Solo", ["Company · inherits the default"]),
            cells: cells(),
          },
          {
            key: "solo-team",
            header: label("users", "Ops", ["Team of Solo · inherits from Solo"]),
            nested: true,
            nestedLast: true,
            cells: cells(),
          },
        ]}
      />
    </div>
  ),
};
