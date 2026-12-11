import {
  BoardLead,
  BoardLine,
  BoardText,
  Chip,
  Container,
  Divider,
  type DotTone,
  MetricStrip,
  Panel,
  Row,
  Stack,
  StatusDot,
  TextLink,
  Typography,
} from "@zibby/design-system";
import type { ReactNode } from "react";
import { NavLink } from "./links";

export enum OverviewPanelTestId {
  Headline = "inbox-overview-headline",
  Bucket = "inbox-overview-bucket",
  Empty = "inbox-overview-empty",
  Open = "inbox-overview-open",
  Showing = "inbox-overview-showing",
}

export interface OverviewPanelProps {
  header: string;
  /** Small source text at the right of the header ("Jira · GitHub"). */
  headerEnd: string;
  /** The display number and its label ("42 waiting for you"). */
  metric: { value: number; label: string };
  buckets: { id: string; tone: DotTone; label: string; n: number }[];
  /** Pre-rendered top rows; none shows `emptyText`. */
  rows: ReactNode[];
  /** Footer text under the rows ("Showing 5 of 12"); omitted when nothing is listed. */
  showing?: string;
  emptyText: string;
  openHref?: string;
  openLabel?: string;
  /** Replaces the counts and rows while the panel's own query loads or fails (header stays). */
  state?: ReactNode;
  testId?: string;
}

/**
 * One calm Overview panel: sentence-case header + source text, a display number, the bucket
 * capsules (round state dot + label + mono count), the top rows and a footer link.
 */
export function OverviewPanel({
  header,
  headerEnd,
  metric,
  buckets,
  rows,
  showing,
  emptyText,
  openHref,
  openLabel,
  state,
  testId,
}: OverviewPanelProps) {
  return (
    <Panel
      data-testid={testId}
      header={header}
      headerEnd={headerEnd}
      headerRule={false}
      radius="lg"
    >
      {state ? (
        <Container padding="200">{state}</Container>
      ) : (
        <Stack gap="0">
          <Container padding={["150", "200", "200", "200"]}>
            <Stack gap="150">
              <MetricStrip
                data-testid={OverviewPanelTestId.Headline}
                items={[{ id: "metric", label: metric.label, value: metric.value }]}
                size="hero"
              />
              <Row wrap gap="75">
                {buckets.map((b) => (
                  <Chip key={b.id} tone="idle">
                    <StatusDot size="75" tone={b.tone} />
                    {b.label}
                    <Typography
                      mono
                      as="span"
                      data-testid={`${OverviewPanelTestId.Bucket}-${b.id}`}
                      type="note"
                      variant="primary"
                    >
                      {b.n}
                    </Typography>
                  </Chip>
                ))}
              </Row>
            </Stack>
          </Container>
          <Divider />
          {rows.length > 0 ? (
            <Container padding={["75", "100"]}>
              <Stack gap="0">{rows}</Stack>
            </Container>
          ) : (
            <Container padding={["150", "200"]}>
              <Typography data-testid={OverviewPanelTestId.Empty} type="bodySm" variant="secondary">
                {emptyText}
              </Typography>
            </Container>
          )}
          {(showing && rows.length > 0) || openHref ? (
            <>
              <Divider />
              <Container padding={["100", "200"]}>
                <Row gap="150" justify="between">
                  <Typography data-testid={OverviewPanelTestId.Showing} type="label">
                    {rows.length > 0 ? showing : null}
                  </Typography>
                  {openHref && (
                    <TextLink
                      data-testid={OverviewPanelTestId.Open}
                      href={openHref}
                      linkComponent={NavLink}
                    >
                      <Typography type="label" variant="primary">
                        {openLabel}
                      </Typography>
                    </TextLink>
                  )}
                </Row>
              </Container>
            </>
          ) : null}
        </Stack>
      )}
    </Panel>
  );
}

/**
 * A clickable top row of an Overview panel (link to a detail / focused PR), built from the Bridge
 * widget row parts: a glyph (tracker / CI), the mono id + title, a meta line; state at the right.
 */
export function OverviewRow({
  href,
  glyph,
  lead,
  title,
  sub,
  trailing,
  testId,
}: {
  href: string;
  glyph: ReactNode;
  lead: string;
  title: string;
  sub?: string;
  trailing: ReactNode;
  testId?: string;
}) {
  return (
    <TextLink data-testid={testId} href={href} linkComponent={NavLink}>
      <Container padding={["75", "100"]}>
        <Row gap="150">
          <Container grow minW0>
            <BoardLead lead={glyph}>
              <BoardLine baseline gap="8">
                <BoardText kind="rowId">{lead}</BoardText>
                <BoardText truncate kind="rowTitle" title={title}>
                  {title}
                </BoardText>
              </BoardLine>
              {sub ? (
                <BoardLine gap="6">
                  <BoardText truncate kind="rowMeta">
                    {sub}
                  </BoardText>
                </BoardLine>
              ) : null}
            </BoardLead>
          </Container>
          <Container shrink={false}>{trailing}</Container>
        </Row>
      </Container>
    </TextLink>
  );
}
