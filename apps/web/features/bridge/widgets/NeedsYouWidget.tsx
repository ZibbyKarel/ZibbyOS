"use client";

import type { BriefingNeedsYouItem } from "@zibby/contracts";
import {
  Container,
  FeedRow,
  Icon,
  type IconName,
  StickyLabel,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { useNow } from "../../../hooks/useNow";
import { compactAgo } from "../../../utils/time";
import { useBriefingQuery } from "../../briefing/queries";
import { issueHref } from "../../inbox/inbox";
import type { BridgeWidgetProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export enum NeedsYouWidgetTestId {
  Row = "needs-you-widget-row",
  Empty = "needs-you-widget-empty",
}

export const NEEDS_YOU_GROUP_ORDER = [
  "question",
  "approval",
  "pr-merge",
  "parked",
  "goal",
  "ci-red",
  "proposal",
  "todo",
] as const satisfies readonly BriefingNeedsYouItem["kind"][];

const GLYPH: Record<BriefingNeedsYouItem["kind"], IconName> = {
  question: "chat",
  approval: "bell",
  "pr-merge": "branch",
  parked: "clock",
  goal: "compass",
  "ci-red": "pulse",
  proposal: "spark",
  todo: "tasks",
};

/**
 * "Potřebuje tě": every pending decision from the briefing's `needsYou`, grouped by kind. A row
 * opens the sheet or page where the decision already lives. Summaries are agent-written and
 * render as plain text.
 */
export function NeedsYouWidget({
  widget,
  onEmptyChange,
  onCountChange,
  selection,
  onOpen,
}: BridgeWidgetProps) {
  const t = useTranslations("bridge.widgets.needsYou");
  const router = useRouter();
  const now = useNow(60_000);
  const query = useBriefingQuery();
  const items = query.data?.needsYou ?? [];

  useWidgetReport(
    {
      loading: query.isPending,
      count: query.isPending ? undefined : items.length,
      you: items.length,
      failed: query.isError,
    },
    { onEmptyChange, onCountChange },
  );

  if (query.isError) return <QueryError onRetry={() => void query.refetch()} variant="block" />;
  if (query.isPending) return null;
  if (items.length === 0) {
    return (
      <Container padding="150">
        <Typography
          data-testid={NeedsYouWidgetTestId.Empty}
          size="caption"
          type="note"
          variant="secondary"
        >
          {t("empty")}
        </Typography>
      </Container>
    );
  }

  const go = (href: string) => () => router.push(href as Route);

  /** What a click does; `undefined` = the row is decided elsewhere (the Návrhy widget). */
  const open = (item: BriefingNeedsYouItem, key: string): (() => void) | undefined => {
    const { approvalId, goalId, runRef, taskId, projectId, itemId } = item.refs;
    switch (item.kind) {
      case "question":
      case "approval":
        return approvalId
          ? () => onOpen({ kind: "approval", id: approvalId, widgetId: widget.id, key })
          : undefined;
      case "goal":
        return goalId
          ? () => onOpen({ kind: "goal", id: goalId, widgetId: widget.id, key })
          : undefined;
      case "parked":
      case "todo":
        if (runRef) {
          const href = `/activity/runs/${runRef}`;
          return () => onOpen({ kind: "run", id: runRef, href, widgetId: widget.id, key });
        }
        return taskId ? go(`/work/tasks/${taskId}`) : undefined;
      case "pr-merge":
        return projectId && itemId
          ? go(issueHref({ id: itemId, project: { id: projectId, name: "" } }))
          : undefined;
      case "ci-red":
        return item.projectId ? go(`/projects/${item.projectId}`) : undefined;
      case "proposal":
        return undefined;
    }
  };

  return (
    <>
      {NEEDS_YOU_GROUP_ORDER.map((kind) => {
        const rows = items.filter((i) => i.kind === kind);
        if (rows.length === 0) return null;
        return (
          <Fragment key={kind}>
            <StickyLabel surface="bg">{t(`group.${kind}`)}</StickyLabel>
            {rows.map((item) => {
              const key = `${widget.id}:${item.kind}:${item.id}`;
              return (
                <Container data-testid={NeedsYouWidgetTestId.Row} key={key}>
                  <FeedRow
                    age={compactAgo(item.at, now)}
                    glyph={<Icon name={GLYPH[item.kind]} size="xs" />}
                    glyphLabel={t(`group.${item.kind}`)}
                    onClick={open(item, key)}
                    rowKey={key}
                    selected={selection?.key === key}
                    text={item.summary}
                  />
                </Container>
              );
            })}
          </Fragment>
        );
      })}
    </>
  );
}
