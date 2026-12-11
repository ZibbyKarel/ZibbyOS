"use client";

import { Grid, Row, StateGlyph, StatusDot, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { prCiState } from "../../bridge/state/prStatus";
import { CI_ICON } from "../../bridge/widgets/PrFilterControls";
import { CI_TONE } from "../../bridge/widgets/PrsWidget";
import { brandSourceIcon } from "../../integrations/kindIcon";
import { InboxLoading, InboxPage } from "../components/InboxPage";
import { OverviewPanel, OverviewRow } from "../components/OverviewPanel";
import { PR_BLOCKER_TONE, ZIBBY_STATUS_TONE } from "../components/zibbyStatus";
import {
  compareItems,
  comparePrs,
  isActionable,
  isMineBlocked,
  isSourceStatusShown,
  itemKey,
  itemScope,
  passesFilters,
  prListHref,
  splitPrs,
  zibbyStatus,
} from "../inbox";
import { useInboxItemsQuery, useInboxPrsQuery } from "../queries";
import { useInboxFilters } from "../useInboxFilters";
import { issueHref } from "../components/IssueRow";

export enum InboxOverviewScreenTestId {
  Issues = "inbox-overview-issues",
  Prs = "inbox-overview-prs",
}

/** Top rows per panel (design: 5 issues, 4 pull requests). */
const TOP_ISSUES = 5;
const TOP_PRS = 4;

/**
 * `/dashboard/inbox` — two calm panels (spec decision 14): the issues that need you and
 * the pull requests to review / blocked of mine, each with its top rows and a link
 * to the sub-page. Both use the shared filters; the sub-nav counters do not.
 */
export function InboxOverviewScreen() {
  const t = useTranslations("inboxPage");
  const tCi = useTranslations("bridge.widgets.prs.ci");
  const { filters } = useInboxFilters();
  const itemsQuery = useInboxItemsQuery();
  const prsQuery = useInboxPrsQuery();

  const actionable = useMemo(
    () =>
      (itemsQuery.data?.items ?? [])
        .filter((item) => isActionable(item) && passesFilters(filters, itemScope(item)))
        .sort(compareItems),
    [itemsQuery.data, filters],
  );
  const { toReview, mine } = useMemo(
    () => splitPrs(prsQuery.data?.prs ?? [], filters),
    [prsQuery.data, filters],
  );
  const mineBlocked = mine.filter(isMineBlocked);
  const prRows = [...toReview, ...mineBlocked].sort(comparePrs);
  const topPrs = prRows.slice(0, TOP_PRS);
  const topIssues = actionable.slice(0, TOP_ISSUES);
  const count = (status: "new" | "waiting") =>
    actionable.filter((i) => zibbyStatus(i) === status).length;

  return (
    <InboxPage
      errors={[...(itemsQuery.data?.errors ?? []), ...(prsQuery.data?.errors ?? [])]}
      items={itemsQuery.data}
      status={itemsQuery}
      view="overview"
    >
      <Grid align="start" cols={1} gap="200" lg={2}>
        <OverviewPanel
          buckets={(["new", "waiting"] as const).map((status) => ({
            id: status,
            tone: ZIBBY_STATUS_TONE[status],
            label: t(`status.${status}`),
            n: count(status),
          }))}
          emptyText={t("overview.noIssues")}
          header={t("overview.issuesHeader")}
          headerEnd={t("overview.issuesSources")}
          metric={{ value: actionable.length, label: t("overview.needYou") }}
          rows={topIssues.map((item) => (
            <OverviewRow
              glyph={
                <StateGlyph
                  icon={brandSourceIcon(item.source.kind)}
                  label={t(`source.${item.source.kind}`)}
                  tone="neutral"
                />
              }
              href={issueHref(item)}
              key={item.id}
              lead={itemKey(item)}
              sub={item.project.name}
              testId={`${InboxOverviewScreenTestId.Issues}-${item.id}`}
              title={item.name}
              trailing={
                isSourceStatusShown(zibbyStatus(item)) ? (
                  item.sourceStatus && (
                    <Typography type="label" variant="secondary">
                      {item.sourceStatus.name}
                    </Typography>
                  )
                ) : (
                  <Row gap="75">
                    <StatusDot tone={ZIBBY_STATUS_TONE[zibbyStatus(item)]} />
                    <Typography type="label" variant="secondary">
                      {t(`status.${zibbyStatus(item)}`)}
                    </Typography>
                  </Row>
                )
              }
            />
          ))}
          showing={t("overview.showing", { shown: topIssues.length, total: actionable.length })}
          testId={InboxOverviewScreenTestId.Issues}
        />

        <OverviewPanel
          buckets={[
            {
              id: "to-review",
              tone: "blocked",
              label: t("overview.toReviewBucket"),
              n: toReview.length,
            },
            {
              id: "mine-blocked",
              tone: "error",
              label: t("overview.mineBlockedBucket"),
              n: mineBlocked.length,
            },
          ]}
          emptyText={t("overview.noPrs")}
          header={t("overview.prsHeader")}
          headerEnd={t("overview.prsSources")}
          metric={{ value: toReview.length, label: t("overview.toReviewBucket") }}
          openHref="/dashboard/inbox/pull-requests"
          openLabel={t("overview.openPrs")}
          rows={topPrs.map((pr) => {
            const ci = prCiState(pr);
            return (
              <OverviewRow
                glyph={
                  <StateGlyph
                    icon={CI_ICON[ci].name}
                    label={tCi(ci)}
                    spin={ci === "running"}
                    tone={CI_TONE[ci]}
                  />
                }
                href={prListHref(pr.url)}
                key={pr.number}
                lead={`#${pr.number}`}
                sub={[
                  pr.repo,
                  pr.bucket === "mine"
                    ? t("prs.mine")
                    : pr.reviewReason === "team"
                      ? t("prs.reason.team", { team: pr.reviewTeam ?? "" })
                      : t("prs.reason.direct"),
                ].join(" · ")}
                testId={`${InboxOverviewScreenTestId.Prs}-${pr.number}`}
                title={pr.title}
                trailing={
                  <Row gap="75">
                    <StatusDot tone={PR_BLOCKER_TONE[pr.blocker]} />
                    <Typography type="label" variant="secondary">
                      {t(`blocker.${pr.blocker}`)}
                    </Typography>
                  </Row>
                }
              />
            );
          })}
          showing={t("overview.showing", { shown: topPrs.length, total: prRows.length })}
          state={
            prsQuery.isPending ? (
              <InboxLoading />
            ) : prsQuery.isError ? (
              <QueryError onRetry={() => void prsQuery.refetch()} variant="block" />
            ) : undefined
          }
          testId={InboxOverviewScreenTestId.Prs}
        />
      </Grid>
    </InboxPage>
  );
}
