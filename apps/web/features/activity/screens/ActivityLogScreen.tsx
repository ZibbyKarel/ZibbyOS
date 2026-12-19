"use client";

import { ACTIVITY_GROUPS, DEFAULT_ACTIVITY_VIEW } from "@zibby/contracts";
import type { ActivityEntry, ActivityGroup } from "@zibby/contracts";
import { ACTIVITY_GROUP_OF } from "@zibby/contracts";
import {
  Alert,
  Button,
  CodeBlock,
  Container,
  Copyable,
  CopyableText,
  DenseRow,
  DenseRowList,
  DetailTable,
  Dialog,
  Dropdown,
  EmptyState,
  FilterBar,
  Row,
  Stack,
  StatusDot,
  Tag,
  Typography,
} from "@zibby/design-system";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDepartmentLookup } from "../../departments/useDepartmentLookup";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { clockTime } from "../../../utils/time";
import { useAgentsQuery } from "../../agents";
import { useActivityViewQuery } from "../../settings/queries";
import { buildActivityLog } from "../activityLog";
import { useActivitySummary } from "../useActivitySummary";
import { useActivityFeedInfiniteQuery } from "../queries";
import { useClearUrlParams, useUrlParam } from "../../useUrlParam";

const ALL = "";

export enum ActivityLogScreenTestId {
  /** The row a deep link (`?error=` / `?runRef=&itemId=`) points to. */
  FocusRow = "activity-log-focus-row",
}

/** Unique, order-preserving values of a `refs` field across the loaded feed —
 * the filter options are grounded in what's actually present, not an invented
 * catalog (a raw taskId doesn't have one). */
function uniqueRefValues(
  entries: readonly ActivityEntry[],
  pick: (e: ActivityEntry) => string | undefined,
) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    const v = pick(e);
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/**
 * `/activity/log` (ZB-07) — the live activity log over the activity SSE feed
 * (the same `useActivityFeedInfiniteQuery` + `buildActivityLog` wiring the HUD
 * rail and `ChatLiveLog` already use), promoted to a full screen with a
 * `FilterBar` (department, agent, task, kind-group) and pause/clear controls.
 * Kind visibility (grouped/hidden) still follows `/system/settings/activity`
 * (`useActivityViewQuery`).
 */
export function ActivityLogScreen() {
  const t = useTranslations();
  const summaryOf = useActivitySummary();
  const departments = useDepartmentLookup();
  const locale = useLocale();

  const feed = useActivityFeedInfiniteQuery();
  const { data: view } = useActivityViewQuery();
  const { data: agents = [] } = useAgentsQuery();

  const [department, setDepartment] = useUrlParam("department", ALL);
  const [agent, setAgent] = useUrlParam("agent", ALL);
  const [task, setTask] = useUrlParam("task", ALL);
  const [groupParam, setGroup] = useUrlParam("group", ALL);
  const group = groupParam as ActivityGroup | typeof ALL;
  const [paused, setPaused] = useState(false);
  const [clearedAt, setClearedAt] = useState(0);
  // Deep links to one entry: `?error=<traceId>` (the failure toast, an `api-error`) or
  // `?runRef=<id>&itemId=<id>` (a download row's failure label; restart entries are skipped) or
  // `?entry=<activityEntryId>` (one exact entry, e.g. a download restart).
  const searchParams = useSearchParams();
  const errorTraceId = searchParams.get("error");
  const targetRunRef = searchParams.get("runRef");
  const targetItemId = searchParams.get("itemId");
  const targetEntryId = searchParams.get("entry");
  const [openDetailId, setOpenDetailId] = useState<string | null>(null);

  const liveEntries = useMemo(() => feed.data ?? [], [feed.data]);
  const [frozen, setFrozen] = useState<ActivityEntry[] | null>(null);
  const togglePause = () => {
    setFrozen(paused ? null : liveEntries);
    setPaused((p) => !p);
  };
  const entries = paused && frozen ? frozen : liveEntries;

  const taskOptions = useMemo(() => uniqueRefValues(entries, (e) => e.refs.taskId), [entries]);

  const filtered = useMemo(
    () =>
      entries.filter((e) => {
        if (department && e.refs.department !== department) return false;
        if (agent && e.refs.agentId !== agent) return false;
        if (task && e.refs.taskId !== task) return false;
        if (group && ACTIVITY_GROUP_OF[e.kind] !== group) return false;
        if (new Date(e.at).getTime() <= clearedAt) return false;
        return true;
      }),
    [entries, department, agent, task, group, clearedAt],
  );

  const rows = buildActivityLog(filtered, view ?? DEFAULT_ACTIVITY_VIEW);
  // `entries` is newest-first, so `find` resolves to the newest match.
  const target = errorTraceId
    ? entries.find((e) => e.kind === "api-error" && e.traceId === errorTraceId)
    : targetEntryId
      ? entries.find((e) => e.id === targetEntryId)
      : targetRunRef && targetItemId
        ? entries.find(
            (e) =>
              e.refs.runRef === targetRunRef &&
              e.refs.itemId === targetItemId &&
              e.refs.action !== "downloads.restart",
          )
        : undefined;
  /** "department · agent · task · kind" — the machine refs of one entry, kind as text. */
  const metaOf = (e: ActivityEntry) =>
    [
      e.refs.department && departments.name(e.refs.department),
      e.refs.agentId,
      e.refs.taskId,
      t(`settings.activity.groups.${ACTIVITY_GROUP_OF[e.kind]}`),
    ]
      .filter(Boolean)
      .join(" · ");

  // The linked entry exists but its row isn't shown (filtered / hidden / cleared) — open it directly, once.
  const autoOpened = useRef<string | null>(null);
  const targetRendered = target
    ? rows.some((r) => r.type === "entry" && r.entry.id === target.id)
    : false;
  useEffect(() => {
    if (target && !targetRendered && autoOpened.current !== target.id) {
      autoOpened.current = target.id;
      setOpenDetailId(target.id);
    }
  }, [target, targetRendered]);
  const openDetail = openDetailId ? entries.find((e) => e.id === openDetailId) : undefined;
  const openError = openDetail?.kind === "api-error" ? openDetail : undefined;
  const focusId = targetRendered ? target?.id : undefined;
  // Scroll the deep-linked row into view once, not on every commit (the ref callback re-runs).
  const scrolledTo = useRef<string | null>(null);
  const focusRef = (el: HTMLLIElement | null) => {
    if (!el || !focusId || scrolledTo.current === focusId) return;
    scrolledTo.current = focusId;
    el.scrollIntoView?.({ block: "center" });
  };
  const mergedCount = rows.reduce((n, r) => n + (r.type === "group" ? r.count : 0), 0);
  // New since the pause: live entries newer than the frozen snapshot's newest one.
  const frozenAt = frozen?.[0]?.at;
  const waiting = paused && frozenAt ? liveEntries.filter((e) => e.at > frozenAt).length : 0;

  const clearUrlParams = useClearUrlParams();
  const hasFilters = Boolean(department || agent || task || group);
  const clearFilters = () => {
    clearUrlParams(["department", "agent", "task", "group"]);
  };

  return (
    <Container padding={["250", "350"]}>
      <Stack gap="150">
        <Row wrap align="end" gap="200" justify="between">
          <Stack gap="50">
            <Typography type="h1">{t("activityLog.title")}</Typography>
            <Row wrap gap="75">
              <StatusDot
                aria-hidden
                pulse={!paused}
                size="100"
                tone={paused ? "idle" : "working"}
              />
              <Typography as="span" type="label" variant="secondary">
                {paused ? t("activityLog.paused", { n: waiting }) : t("activityLog.live")}
              </Typography>
              <Typography as="span" type="label">
                ·
              </Typography>
              <Typography as="span" type="label" variant="secondary">
                {t("activityLog.events", { n: filtered.length })}
              </Typography>
              {mergedCount > 0 && (
                <>
                  <Typography as="span" type="label">
                    ·
                  </Typography>
                  <Typography as="span" type="label" variant="secondary">
                    {t("activityLog.merged", { n: mergedCount })}
                  </Typography>
                </>
              )}
            </Row>
          </Stack>
          <Row gap="75">
            <Button intent={paused ? "primary" : "secondary"} onClick={togglePause} size="sm">
              {paused ? t("activityLog.resume") : t("activityLog.pause")}
            </Button>
            <Button intent="ghost" onClick={() => setClearedAt(Date.now())} size="sm">
              {t("activityLog.clear")}
            </Button>
          </Row>
        </Row>

        {paused && <Alert severity="info">{t("activityLog.pausedNotice")}</Alert>}

        <FilterBar onClear={hasFilters ? clearFilters : undefined}>
          <Dropdown
            pill
            active={department !== ALL}
            aria-label={t("activityLog.filter.department")}
            onChange={setDepartment}
            options={[
              { value: ALL, label: t("activityLog.filter.department") },
              ...departments.list.map((d) => ({ value: d.id, label: d.name })),
            ]}
            size="sm"
            value={department}
          />
          <Dropdown
            pill
            active={agent !== ALL}
            aria-label={t("activityLog.filter.agent")}
            onChange={setAgent}
            options={[
              { value: ALL, label: t("activityLog.filter.agent") },
              ...agents.map((a) => ({ value: a.id, label: a.name ?? a.id })),
            ]}
            size="sm"
            value={agent}
          />
          <Dropdown
            pill
            active={task !== ALL}
            aria-label={t("activityLog.filter.task")}
            onChange={setTask}
            options={[
              { value: ALL, label: t("activityLog.filter.task") },
              ...taskOptions.map((id) => ({ value: id, label: id })),
            ]}
            size="sm"
            value={task}
          />
          <Dropdown
            pill
            active={group !== ALL}
            aria-label={t("activityLog.filter.kind")}
            onChange={(v) => setGroup(v as ActivityGroup | typeof ALL)}
            options={[
              { value: ALL, label: t("activityLog.filter.kind") },
              ...ACTIVITY_GROUPS.map((g) => ({
                value: g,
                label: t(`settings.activity.groups.${g}`),
              })),
            ]}
            size="sm"
            value={group}
          />
        </FilterBar>

        {feed.isPending ? (
          <QueryLoading />
        ) : feed.isError ? (
          <QueryError onRetry={() => void feed.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title={t("activityLog.empty")} />
        ) : (
          <Stack gap="0">
            <DenseRowList
              aria-label={t("activityLog.listLabel")}
              aria-live={paused ? "off" : "polite"}
            >
              {rows.map((row) =>
                row.type === "entry" ? (
                  <DenseRow
                    dot={
                      <StatusDot
                        aria-label={
                          row.entry.kind === "api-error"
                            ? t("activityLog.stateError")
                            : t("activityLog.stateEvent")
                        }
                        role="img"
                        tone={row.entry.kind === "api-error" ? "error" : "idle"}
                      />
                    }
                    hint={metaOf(row.entry)}
                    key={row.key}
                    lead={clockTime(row.entry.at, locale)}
                    onOpen={
                      row.entry.kind === "api-error"
                        ? () => setOpenDetailId(row.entry.id)
                        : undefined
                    }
                    ref={row.entry.id === focusId ? focusRef : undefined}
                    testId={row.entry.id === focusId ? ActivityLogScreenTestId.FocusRow : undefined}
                    tint={row.entry.id === focusId ? "focus" : undefined}
                    title={summaryOf(row.entry)}
                    trailing={
                      row.entry.kind === "api-error" ? (
                        <Button
                          icon="warn"
                          intent="ghost"
                          onClick={() => setOpenDetailId(row.entry.id)}
                          size="sm"
                        >
                          {t("activityLog.detail")}
                        </Button>
                      ) : undefined
                    }
                  />
                ) : (
                  <DenseRow
                    dot={
                      <StatusDot aria-label={t("activityLog.stateEvent")} role="img" tone="idle" />
                    }
                    key={row.key}
                    lead={clockTime(row.at, locale)}
                    title={t(`settings.activity.groups.${row.group}`)}
                    trailing={
                      <span title={t("activityLog.mergedTitle", { n: row.count })}>
                        <Tag mono>{`×${row.count}`}</Tag>
                      </span>
                    }
                  />
                ),
              )}
            </DenseRowList>
          </Stack>
        )}
        {!feed.isPending && !feed.isError && feed.hasNextPage && (
          <Row justify="center">
            <Button
              aria-busy={feed.isFetchingNextPage}
              disabled={feed.isFetchingNextPage}
              intent="ghost"
              loading={feed.isFetchingNextPage}
              onClick={() => void feed.fetchNextPage()}
              size="sm"
            >
              {feed.isFetchingNextPage ? t("activityLog.loadingMore") : t("activityLog.loadMore")}
            </Button>
          </Row>
        )}
      </Stack>
      <Dialog
        onClose={() => setOpenDetailId(null)}
        open={Boolean(openDetail)}
        title={
          openError ? (
            <Row gap="100">
              <StatusDot tone="error" />
              <span>{openError.summary}</span>
            </Row>
          ) : openDetail ? (
            summaryOf(openDetail)
          ) : (
            t("activityLog.error.title")
          )
        }
        width="xl"
      >
        {openDetail && !openError && (
          <DetailTable
            rows={[
              { cells: [t("activityLog.error.time"), clockTime(openDetail.at, locale)] },
              { cells: [t("activityLog.error.status"), openDetail.refs.status ?? "—"] },
              { cells: [t("activityLog.entry.run"), openDetail.refs.runRef ?? "—"] },
              { cells: [t("activityLog.entry.item"), openDetail.refs.itemId ?? "—"] },
            ]}
          />
        )}
        {openError && (
          <Stack gap="150">
            <DetailTable
              rows={[
                { cells: [t("activityLog.error.request"), openError.refs.request ?? "—"] },
                {
                  cells: [
                    t("activityLog.error.status"),
                    openError.refs.status ? (
                      <Tag mono tone="error">
                        {openError.refs.status}
                      </Tag>
                    ) : (
                      "—"
                    ),
                  ],
                },
                { cells: [t("activityLog.error.time"), clockTime(openError.at, locale)] },
                ...(openError.traceId
                  ? [
                      {
                        cells: [
                          t("activityLog.error.traceId"),
                          <CopyableText
                            copiedLabel={t("common.copied")}
                            copyFailedLabel={t("common.copyFailed")}
                            copyLabel={t("activityLog.error.copyTrace")}
                            key="trace"
                            text={openError.traceId}
                          />,
                        ],
                      },
                    ]
                  : []),
              ]}
            />
            <Row justify="between">
              <Typography as="span" type="label">
                {t("activityLog.error.response")}
              </Typography>
              {openError.refs.stack && (
                <Copyable
                  copiedLabel={t("common.copied")}
                  copyFailedLabel={t("common.copyFailed")}
                  copyLabel={t("activityLog.error.copy")}
                  reveal="always"
                  text={openError.refs.stack}
                >
                  {/* ponytail: empty child = icon-only copy button; a DS `iconOnly` prop if this spreads */}
                  <></>
                </Copyable>
              )}
            </Row>
            <CodeBlock
              maxHeight="lg"
              text={openError.refs.stack ?? t("activityLog.error.noStack")}
            />
          </Stack>
        )}
      </Dialog>
    </Container>
  );
}
