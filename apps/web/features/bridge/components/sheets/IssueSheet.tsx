"use client";

import {
  AnchoredSheet,
  Container,
  DetailTable,
  type DetailTableRow,
  Markdown,
  MetricStrip,
  type MetricStripItem,
  Pressable,
  SheetAction,
  SheetBanner,
  SheetBlock,
  SheetSection,
  SheetText,
  type StateTone,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useNewTask } from "../../../tasks";
import { useState } from "react";
import { ChatAboutButton } from "../../../chat/components/ChatAboutButton";
import { issueChatAbout } from "../../../chat/chatAbout";
import { useInboxItemsQuery, useInboxPrsQuery } from "../../../inbox/queries";
import {
  canProcessIssue,
  chainKey,
  isSourceStatusShown,
  issueHref,
  itemKey,
  latestTaskId,
  linkedPrOf,
  prListHref,
  zibbyStatus,
} from "../../../inbox/inbox";
import { compactAgo } from "../../../../utils/time";
import { useTeamsQuery } from "../../../teams";
import { EntityRunList, issueRunTone } from "../../../runs/components/EntityRunList";
import { ExternalAnchor } from "../../../inbox/components/links";
import { type SheetProps, geometry, selectionFor } from "./sheetTypes";

const STATUS_TONE: Record<ReturnType<typeof zibbyStatus>, StateTone> = {
  new: "idle",
  waiting: "blocked",
  running: "working",
  done: "done",
};

export enum IssueSheetTestId {
  Summary = "issue-sheet-summary",
}

/**
 * Issue detail: a summary strip (the run detail's look — source state | ZIBBY state when it
 * differs | project | last change), runs and details, then the description; the Issues screen's
 * primary action sits top-right.
 */
export function IssueSheet({ id, anchor, onClose, onOpen, frame }: SheetProps) {
  const t = useTranslations();
  const router = useRouter();
  const { open: openNewTask } = useNewTask();
  const { data } = useInboxItemsQuery();
  const { data: prsData } = useInboxPrsQuery();
  const { data: teams } = useTeamsQuery();
  const [now] = useState(() => Date.now());

  const item = data?.items.find((i) => chainKey(i) === id);
  if (!item) return null;

  const status = zibbyStatus(item);
  const epic = item.parentId ? data?.epics.find((e) => e.id === item.parentId) : undefined;
  const team = item.teamId ? teams?.find((x) => x.id === item.teamId)?.name : undefined;
  const pr = linkedPrOf(item);
  const taskId = latestTaskId(item);
  const source = t(`inboxPage.source.${item.source.kind}`);
  const none = t("bridge.sheet.none");
  const sourceShown = isSourceStatusShown(status);
  const stateLabel = sourceShown ? item.sourceStatus?.name : t(`inboxPage.status.${status}`);
  const updated = compactAgo(item.updatedAt, now);

  const openPr = (url: string) =>
    onOpen ? onOpen(selectionFor("pr", url)) : router.push(prListHref(url) as Route);

  const rows: DetailTableRow[] = [
    { cells: [t("bridge.sheet.issue.epic"), epic ? `${epic.key ?? ""} · ${epic.title}` : "—"] },
    { cells: [t("bridge.sheet.issue.team"), team ?? t("bridge.sheet.issue.noTeam")] },
    { cells: [t("bridge.sheet.issue.source"), `${source} · ${itemKey(item)}`] },
    {
      cells: [
        t("bridge.sheet.issue.pr"),
        pr ? (
          prsData?.prs.some((p) => p.url === pr.url) ? (
            <Pressable onClick={() => openPr(pr.url)}>
              <Typography as="span" type="code">{`#${pr.number} →`}</Typography>
            </Pressable>
          ) : (
            <ExternalAnchor href={pr.url}>{`#${pr.number}`}</ExternalAnchor>
          )
        ) : (
          none
        ),
      ],
    },
  ];
  const runRows = [...item.runs]
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .map((r) => ({
      id: r.runRef ?? r.taskId,
      label: r.prNumber
        ? `${t("runs.entity.kind.implementation")} · #${r.prNumber}`
        : t("runs.entity.kind.implementation"),
      stateLabel: t(`runs.entity.state.${r.outcome}`),
      tone: issueRunTone(r.outcome),
      startedAt: r.startedAt,
      ...(r.finishedAt && { finishedAt: r.finishedAt }),
    }));

  const summary: MetricStripItem[] = [
    {
      id: "state",
      label: t("bridge.sheet.issue.state"),
      value: item.sourceStatus?.name ?? "—",
      hint: source,
    },
    ...(sourceShown
      ? []
      : [{ id: "zibby", label: t("bridge.sheet.issue.zibby"), value: stateLabel ?? "—" }]),
    { id: "project", label: t("bridge.sheet.issue.project"), value: item.project.name },
    { id: "updated", label: t("bridge.sheet.issue.updatedLabel"), value: updated },
  ];

  const href = issueHref(item);
  // Processing is offered in any status until the issue has a run or PR; primary only while new.
  const process = canProcessIssue(item) ? (
    <SheetAction
      intent={status === "new" ? "primary" : "ghost"}
      onClick={() => {
        onClose();
        openNewTask({ issue: item });
      }}
    >
      {t("bridge.sheet.issue.process")}
    </SheetAction>
  ) : null;
  const primary =
    status === "waiting" ? (
      <SheetAction intent="primary" onClick={() => router.push(href as Route)}>
        {t("bridge.sheet.issue.respond")}
      </SheetAction>
    ) : status === "running" && taskId ? (
      <SheetAction intent="primary" onClick={() => router.push(`/work/tasks/${taskId}` as Route)}>
        {t("bridge.sheet.issue.viewRun")}
      </SheetAction>
    ) : null;

  return (
    <AnchoredSheet
      {...geometry(anchor, frame)}
      actions={
        <>
          <ChatAboutButton about={issueChatAbout(item, itemKey(item))} />
          {process}
          {primary}
        </>
      }
      banner={
        status === "waiting" && item.lastFailureReason ? (
          <SheetBanner
            icon="warn"
            text={
              item.failureKind === "stuck"
                ? t("roadmap.dialog.failureStuck")
                : item.lastFailureReason
            }
            title={`${t("bridge.sheet.needsYou", { kind: item.lifecycle })} · ${t("bridge.sheet.waiting", { wait: updated })}`}
            tone="blocked"
          />
        ) : undefined
      }
      closeLabel={t("bridge.sheet.close")}
      copyId={itemKey(item)}
      footerNote={t(`bridge.sheet.issue.note.${status}`)}
      glyph="bug"
      kind={`${t("bridge.sheet.kind.issue")} · ${source}`}
      meta={
        <Typography as="span" type="labelSm" variant="secondary">
          {epic
            ? t("bridge.sheet.issue.epicChip", { key: epic.key ?? epic.title })
            : t("bridge.sheet.issue.noEpic")}
        </Typography>
      }
      onClose={onClose}
      title={item.name}
      titleHref={item.source.url ?? undefined}
      tones={
        stateLabel
          ? [{ tone: STATUS_TONE[status], label: stateLabel, loud: status === "waiting" }]
          : []
      }
    >
      <Container data-testid={IssueSheetTestId.Summary} padding={["150", "300", "0", "300"]}>
        <MetricStrip items={summary} />
      </Container>
      <SheetSection>
        {runRows.length > 0 ? (
          <SheetBlock label={t("runs.entity.title")}>
            <EntityRunList
              onOpen={(runId) =>
                onOpen
                  ? onOpen(selectionFor("run", runId))
                  : router.push(`/activity/runs/${runId}` as Route)
              }
              rows={runRows}
            />
          </SheetBlock>
        ) : null}
        <SheetBlock label={t("bridge.sheet.details")}>
          <DetailTable rows={rows} />
        </SheetBlock>
        <SheetBlock label={t("bridge.sheet.description")}>
          {item.description?.trim() ? (
            <Markdown escapeHtml source={item.description} />
          ) : (
            <SheetText lines={[t("bridge.sheet.issue.noDescription")]} />
          )}
        </SheetBlock>
      </SheetSection>
    </AnchoredSheet>
  );
}
