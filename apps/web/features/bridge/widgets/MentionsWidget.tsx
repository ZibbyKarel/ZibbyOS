"use client";

import { FeedRow, Icon, type IconName, StickyLabel } from "@zibby/design-system";
import type { ChannelItem, IntegrationKind } from "@zibby/contracts";
import { useLocale } from "next-intl";
import { Fragment, useMemo } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { useNow } from "../../../hooks/useNow";
import { compactAgo } from "../../../utils/time";
import { useChannelItemsQuery } from "../../integrations/queries";
import type { BridgeWidgetProps } from "./registry";
import { useWidgetReport } from "./useWidgetReport";

export const MENTION_KINDS = [
  "jira",
  "github",
  "gitlab",
  "slack",
  "email",
] as const satisfies readonly IntegrationKind[];
export const MENTIONS_LIMIT = 50;

/** The feed's source marks: brand icons where the DS has one; email keeps "@" (no mail icon yet). */
const GLYPH: Partial<Record<IntegrationKind, IconName>> = {
  github: "github",
  gitlab: "gitlab",
  jira: "jira",
  slack: "chat",
};

export function mentionGlyph(kind: IntegrationKind) {
  const name = GLYPH[kind];
  return name ? <Icon name={name} size="xs" /> : "@";
}

const DAY_MS = 86_400_000;
const dayStart = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** "Today" / "Yesterday" (locale-aware, no catalog key), else a short date. */
export function dayLabel(iso: string, now: number, locale: string): string {
  const diff = Math.round((dayStart(now) - dayStart(Date.parse(iso))) / DAY_MS);
  if (diff <= 1 && diff >= 0) {
    const label = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-diff, "day");
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  return new Date(iso).toLocaleDateString(locale, { day: "numeric", month: "numeric" });
}

/** Conversational channel items, dismissed ones dropped, newest first, capped. */
export function mentionItems(items: readonly ChannelItem[]): ChannelItem[] {
  return items
    .filter(
      (i) =>
        (MENTION_KINDS as readonly IntegrationKind[]).includes(i.kind) && i.state !== "ignored",
    )
    .sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))
    .slice(0, MENTIONS_LIMIT);
}

/**
 * Mentions: a read-only list of channel items (already "mine and mentions" by ingest) from Jira,
 * GitHub, GitLab, Slack and email. List only — a row opens its source in a new tab; reply comes later.
 */
export function MentionsWidget({ widget, onEmptyChange, onCountChange }: BridgeWidgetProps) {
  const now = useNow(60_000);
  const locale = useLocale();
  const query = useChannelItemsQuery();
  const rows = useMemo(() => mentionItems(query.data ?? []), [query.data]);

  useWidgetReport(
    {
      loading: query.isPending,
      count: query.isPending ? undefined : rows.length,
      you: 0,
      failed: query.isError,
    },
    { onEmptyChange, onCountChange },
  );

  if (query.isError) return <QueryError onRetry={() => void query.refetch()} variant="block" />;

  return (
    <>
      {rows.map((i, n) => {
        const day = dayLabel(i.receivedAt, now, locale);
        const prev = rows[n - 1];
        const newDay = !prev || dayLabel(prev.receivedAt, now, locale) !== day;
        return (
          <Fragment key={i.id}>
            {newDay ? <StickyLabel surface="bg">{day}</StickyLabel> : null}
            <FeedRow
              age={compactAgo(i.receivedAt, now)}
              glyph={mentionGlyph(i.kind)}
              glyphLabel={i.kind}
              onClick={
                i.url ? () => window.open(i.url, "_blank", "noopener,noreferrer") : undefined
              }
              rowKey={`${widget.id}:${i.id}`}
              text={i.text}
              who={i.from}
            />
          </Fragment>
        );
      })}
    </>
  );
}
