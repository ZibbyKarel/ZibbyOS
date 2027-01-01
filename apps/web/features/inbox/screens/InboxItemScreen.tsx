"use client";

import type { InboxRoadmapItem } from "@zibby/contracts";
import {
  Alert,
  Button,
  CodeBlock,
  Container,
  CopyableText,
  type DotTone,
  EmptyState,
  Grid,
  Markdown,
  MetricStrip,
  Panel,
  Row,
  Stack,
  StateGlyph,
  StatePill,
  StatusDot,
  type SubNavLinkComponent,
  Tag,
  TextLink,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useNewTask } from "../../tasks";
import { useMemo } from "react";
import { QueryError } from "../../../components/LoadError/QueryError";
import { QueryLoading } from "../../../components/LoadingState/QueryLoading";
import { PageBreadcrumb } from "../../../components/layout/PageBreadcrumb";
import { useNow } from "../../../hooks/useNow";
import { issueChatAbout } from "../../chat/chatAbout";
import { ChatAboutButton } from "../../chat/components/ChatAboutButton";
import { useCompaniesQuery } from "../../companies";
import { brandSourceIcon } from "../../integrations/kindIcon";
import { useTeamsQuery } from "../../teams";
import { ExternalAnchor, NavLink } from "../components/links";
import { PR_BLOCKER_TONE, ZibbyStatusLabel } from "../components/zibbyStatus";
import {
  canProcessIssue,
  differsFromSource,
  findPr,
  isSourceStatusShown,
  issueHref,
  itemKey,
  latestTaskId,
  linkedPrOf,
  prListHref,
  zibbyStatus,
} from "../inbox";
import { useProjectsQuery } from "../../projects/queries";
import { AssigneeSelect } from "../../roadmap/components/AssigneeSelect";
import { TicketActions } from "../../roadmap/components/TicketActions";
import { TicketNotices } from "../../roadmap/components/TicketNotices";
import { usePlayRoadmapItemMutation } from "../../roadmap/mutations/usePlayRoadmapItemMutation";
import { useUpdateRoadmapItemMutation } from "../../roadmap/mutations/useUpdateRoadmapItemMutation";
import { useRoadmapItemQuery } from "../../roadmap/queries/useRoadmapItemQuery";
import { useInboxItemsQuery, useInboxPrsQuery } from "../queries";
import { useElapsedLabel } from "../useElapsedLabel";
import { useInboxItemActions } from "../useInboxItemActions";

export enum InboxItemScreenTestId {
  Root = "inbox-item-root",
  Title = "inbox-item-title",
  Back = "inbox-item-back",
  Hide = "inbox-item-hide",
  Process = "inbox-item-process",
  ViewRun = "inbox-item-view-run",
  Status = "inbox-item-status",
  Drift = "inbox-item-drift",
  Waiting = "inbox-item-waiting",
  Description = "inbox-item-description",
  Log = "inbox-item-log",
  LinkedPr = "inbox-item-linked-pr",
  Meta = "inbox-item-meta",
  MetaProject = "inbox-item-meta-project",
  MetaCompany = "inbox-item-meta-company",
  MetaTeam = "inbox-item-meta-team",
  Scope = "inbox-item-scope",
  Context = "inbox-item-context",
  NotFound = "inbox-item-not-found",
  Play = "inbox-item-play",
  Assignee = "inbox-item-assignee",
  Resolution = "inbox-item-resolution",
  DuplicateOf = "inbox-item-duplicate-of",
}

export interface InboxItemScreenProps {
  projectId: string;
  itemId: string;
}

interface LogEntry {
  at: string;
  text: string;
  /** The event's round marker: done emerald, fail rose, info sky. */
  tone: DotTone;
}

function MetaRow({
  label,
  value,
  href,
  testId,
}: {
  label: string;
  value: string;
  href?: string;
  testId?: string;
}) {
  const text = <Typography type="bodySm">{value}</Typography>;
  return (
    <Row gap="150">
      <Container shrink={false} width="6rem">
        <Typography type="label">{label}</Typography>
      </Container>
      <Container grow minW0>
        {href ? (
          <TextLink data-testid={testId} href={href} linkComponent={NavLink}>
            {text}
          </TextLink>
        ) : (
          text
        )}
      </Container>
    </Row>
  );
}

/**
 * `/dashboard/inbox/issues/[projectId]/[itemId]` — read-only item detail (a page, not a
 * dialog): the source's task (title, description) next to ZIBBY's execution
 * (status strip, the execution log as an event chain with round markers, linked PR); a side
 * column with the context and why the item is in the inbox. Sections are calm cards. It never edits the task; "waiting for you" only
 * shows when the lifecycle says so — a failed run's reason or a PR awaiting merge.
 */
export function InboxItemScreen({ projectId, itemId }: InboxItemScreenProps) {
  const itemsQuery = useInboxItemsQuery();
  const item = itemsQuery.data?.items.find((i) => i.id === itemId && i.projectId === projectId);

  if (itemsQuery.isPending) return <ItemLoading />;
  if (item) return <InboxItemView item={item} />;
  return (
    <StoredItem
      itemId={itemId}
      projectId={projectId}
      retryList={itemsQuery.isError ? () => void itemsQuery.refetch() : undefined}
    />
  );
}

function ItemLoading() {
  return (
    <Container padding={["300", "350"]}>
      <QueryLoading />
    </Container>
  );
}

/** The ticket page of an item the Inbox list does not carry (manual, closed, out of scope,
 * or the list failed): read it from the store instead. */
function StoredItem({
  projectId,
  itemId,
  retryList,
}: InboxItemScreenProps & {
  /** Set only when the Inbox list failed: the item may exist there alone. */
  retryList?: () => void;
}) {
  const t = useTranslations("inboxPage");
  const router = useRouter();
  const stored = useRoadmapItemQuery(projectId, itemId, true);
  const projects = useProjectsQuery();

  if (stored.data) {
    if (projects.isPending) return <ItemLoading />;
    const project = projects.data?.find((p) => p.id === projectId);
    return (
      <InboxItemView
        diskOnly
        item={{
          ...stored.data,
          project: { id: projectId, name: project?.name ?? projectId },
          companyId: project?.companyId ?? undefined,
          teamId: project?.teamId ?? undefined,
          hidden: false,
          hasRecord: true,
        }}
      />
    );
  }
  if (stored.isPending) return <ItemLoading />;
  // Only the store's 404 means "no such ticket"; anything else is an outage.
  const status = (stored.error as { status?: number } | null)?.status;
  if (status !== 404 || retryList) {
    return (
      <Container padding={["300", "350"]}>
        <QueryError
          onRetry={() => {
            retryList?.();
            void stored.refetch();
          }}
        />
      </Container>
    );
  }
  return (
    <Container padding={["300", "350"]}>
      <Stack gap="250">
        <PageBreadcrumb
          items={[
            { label: t("title.issues"), href: "/dashboard/inbox" },
            { label: t("detail.crumb", { key: itemId }) },
          ]}
          linkComponent={NavLink as SubNavLinkComponent}
        />
        <EmptyState
          action={
            <Button
              intent="secondary"
              onClick={() => router.push("/dashboard/inbox" as Route)}
              size="sm"
            >
              {t("detail.back")}
            </Button>
          }
          body={t("detail.notFoundBody")}
          data-testid={InboxItemScreenTestId.NotFound}
          title={t("detail.notFoundTitle")}
        />
      </Stack>
    </Container>
  );
}

function InboxItemView({
  item: it,
  diskOnly = false,
}: {
  item: InboxRoadmapItem;
  /** Read from the store: the Inbox cannot hide or process it and knows no sync facts. */
  diskOnly?: boolean;
}) {
  const t = useTranslations("inboxPage");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const { open: openNewTask } = useNewTask();
  const now = useNow(60_000);
  const elapsedLabel = useElapsedLabel();
  const manual = it.source.kind === "manual";
  const duplicate = useRoadmapItemQuery(it.projectId, it.duplicateOf ?? "", !!it.duplicateOf);
  const prsQuery = useInboxPrsQuery();
  const { data: companies } = useCompaniesQuery();
  const { data: teams } = useTeamsQuery();
  const actions = useInboxItemActions();
  const tRoadmap = useTranslations("roadmap");
  const playMutation = usePlayRoadmapItemMutation(it.projectId);
  const updateMutation = useUpdateRoadmapItemMutation(it.projectId);

  const prRef = linkedPrOf(it);
  const pr = findPr(prsQuery.data?.prs ?? [], prRef);

  const log = useMemo<LogEntry[]>(() => {
    const source = t(`source.${it.source.kind}`);
    const entries: LogEntry[] = [];
    for (const run of it.runs) {
      entries.push({
        at: run.startedAt,
        text: t("detail.log.started", { task: run.taskId }),
        tone: "thinking",
      });
      if (run.prNumber !== undefined) {
        entries.push({
          at: run.finishedAt ?? run.startedAt,
          text: t("detail.log.prOpened", { n: run.prNumber }),
          tone: "thinking",
        });
      }
      if (run.finishedAt) {
        entries.push({
          at: run.finishedAt,
          text: t("detail.log.finished", {
            task: run.taskId,
            outcome: t(`detail.log.outcome.${run.outcome}`),
          }),
          tone: run.outcome === "failed" ? "error" : run.outcome === "done" ? "done" : "thinking",
        });
      }
    }
    if (it.lifecycle === "failed" && it.lastFailureReason) {
      entries.push({
        at: it.updatedAt,
        text: t("detail.log.failure", {
          reason:
            it.failureKind === "stuck" ? tRoadmap("dialog.failureStuck") : it.lastFailureReason,
        }),
        tone: "error",
      });
    }
    if (!diskOnly) {
      entries.push({
        at: it.syncedAt ?? it.updatedAt,
        text: t("detail.log.synced", {
          source,
          scope: (it.scopeReasons ?? []).map((r) => t(`scope.${r}`)).join(", ") || "—",
        }),
        tone: "thinking",
      });
    }
    return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }, [diskOnly, it, t, tRoadmap]);

  const status = zibbyStatus(it);
  const key = itemKey(it);
  const sourceName = t(`source.${it.source.kind}`);
  const taskId = latestTaskId(it);
  const canHide = !diskOnly && !!it.source.integrationId && !!it.source.externalId;
  const company = it.companyId ? companies?.find((c) => c.id === it.companyId) : undefined;
  const team = it.teamId ? teams?.find((x) => x.id === it.teamId) : undefined;
  const waitingFailed = it.lifecycle === "failed";
  const waitingMerge = it.lifecycle === "awaiting-merge";
  const viewRun = () => router.push(`/work/tasks/${taskId}` as Route);

  return (
    <Container data-testid={InboxItemScreenTestId.Root} padding={["300", "350"]}>
      <Stack gap="250">
        <PageBreadcrumb
          items={[
            { label: t("title.issues"), href: "/dashboard/inbox" },
            { label: t("detail.crumb", { key }) },
          ]}
          linkComponent={NavLink as SubNavLinkComponent}
        />

        <Row align="start" gap="200" justify="between">
          <Stack grow gap="100">
            <TextLink
              data-testid={InboxItemScreenTestId.Back}
              href="/dashboard/inbox"
              linkComponent={NavLink}
            >
              <Typography type="label">{t("detail.back")}</Typography>
            </TextLink>
            <Row gap="75">
              <StateGlyph
                icon={brandSourceIcon(it.source.kind)}
                label={sourceName}
                tone="neutral"
              />
              <Typography type="label">
                <CopyableText
                  copiedLabel={tCommon("copied")}
                  copyFailedLabel={tCommon("copyFailed")}
                  copyLabel={tCommon("copyId")}
                  text={key}
                />
                {` · ${[sourceName, it.project.name].join(" · ")}`}
              </Typography>
            </Row>
            {it.source.url ? (
              <TextLink
                data-testid={InboxItemScreenTestId.Title}
                href={it.source.url}
                linkComponent={ExternalAnchor}
              >
                <Typography wrapAnywhere type="h1">
                  {it.name}
                </Typography>
              </TextLink>
            ) : (
              <Typography wrapAnywhere data-testid={InboxItemScreenTestId.Title} type="h1">
                {it.name}
              </Typography>
            )}
          </Stack>
          <Container maxWidth="50%" shrink={false}>
            <Row wrap gap="100" justify="end">
              <ChatAboutButton about={issueChatAbout(it, key)} />
              {canHide && (
                <Button
                  data-testid={InboxItemScreenTestId.Hide}
                  intent="secondary"
                  onClick={() => actions.toggleHidden(it)}
                  size="sm"
                >
                  {it.hidden ? t("row.unhide") : t("row.hide")}
                </Button>
              )}
              {it.hasRecord && <TicketActions item={it} />}
              {it.hasRecord && it.level === "task" && it.lifecycle === "todo" && !it.goalId && (
                <Button
                  data-testid={InboxItemScreenTestId.Play}
                  icon="play"
                  intent="secondary"
                  loading={playMutation.isPending}
                  onClick={() =>
                    playMutation.mutate({
                      params: { projectId: it.projectId, itemId: it.id },
                      body: {},
                    })
                  }
                  size="sm"
                >
                  {tRoadmap("card.play")}
                </Button>
              )}
              {!diskOnly && canProcessIssue(it) && (
                <Button
                  data-testid={InboxItemScreenTestId.Process}
                  {...(status !== "new" && { intent: "secondary" as const })}
                  onClick={() => openNewTask({ issue: it })}
                  size="sm"
                >
                  {t("row.process")}
                </Button>
              )}
              {status === "running" && taskId && (
                <Button data-testid={InboxItemScreenTestId.ViewRun} onClick={viewRun} size="sm">
                  {t("row.viewRun")}
                </Button>
              )}
            </Row>
          </Container>
        </Row>

        <Panel data-testid={InboxItemScreenTestId.Status} padding={["150", "200"]} radius="lg">
          <MetricStrip
            items={[
              ...(manual
                ? []
                : [
                    {
                      id: "source",
                      label: t("detail.sourceStatus", { source: sourceName }),
                      value: it.sourceStatus?.name ?? "—",
                    },
                  ]),
              ...(isSourceStatusShown(status)
                ? []
                : [
                    {
                      id: "execution",
                      label: t("detail.execution"),
                      value: <ZibbyStatusLabel status={status} />,
                    },
                  ]),
              ...(it.resolution
                ? [
                    {
                      id: "resolution",
                      label: t("detail.resolution"),
                      value: (
                        <Row data-testid={InboxItemScreenTestId.Resolution} gap="75">
                          {tRoadmap(
                            it.resolution === "duplicate"
                              ? "closeDialog.duplicate"
                              : "closeDialog.wontDo",
                          )}
                          {it.duplicateOf && (
                            <TextLink
                              data-testid={InboxItemScreenTestId.DuplicateOf}
                              href={issueHref({ id: it.duplicateOf, project: it.project })}
                              linkComponent={NavLink}
                            >
                              {duplicate.data?.name ?? it.duplicateOf}
                            </TextLink>
                          )}
                          {it.duplicateOf && duplicate.data && (
                            <Typography mono type="label">
                              {it.duplicateOf}
                            </Typography>
                          )}
                        </Row>
                      ),
                    },
                  ]
                : []),
              {
                id: "changed",
                label: t("detail.lastChange"),
                value: elapsedLabel(it.updatedAt, now),
              },
            ]}
          />
        </Panel>

        {differsFromSource(it) && (
          <Alert data-testid={InboxItemScreenTestId.Drift} severity="warn" title={t("row.differs")}>
            {t("detail.differsBody", {
              source: sourceName,
              status: it.sourceStatus?.name ?? "",
            })}
          </Alert>
        )}

        <Grid cols={1} gap="200" sidebar="right">
          <Stack gap="200">
            <TicketNotices item={it} />
            {(waitingFailed || waitingMerge) && (
              <Alert
                data-testid={InboxItemScreenTestId.Waiting}
                severity="warn"
                title={t("detail.waiting")}
              >
                <Stack gap="150">
                  <Typography type="body">
                    {waitingFailed
                      ? it.failureKind === "stuck"
                        ? tRoadmap("dialog.failureStuck")
                        : (it.lastFailureReason ?? t("detail.waitFailedNoReason"))
                      : prRef
                        ? t("detail.waitMerge", { n: prRef.number })
                        : t("detail.waitMergeNoPr")}
                  </Typography>
                  <Row wrap gap="100">
                    {waitingMerge && prRef && (
                      <Button
                        onClick={() =>
                          router.push(
                            (pr
                              ? prListHref(prRef.url)
                              : "/dashboard/inbox/pull-requests") as Route,
                          )
                        }
                        size="sm"
                      >
                        {t("detail.openPr")}
                      </Button>
                    )}
                    {waitingFailed && taskId && (
                      <Button intent="secondary" onClick={viewRun} size="sm">
                        {t("row.viewRun")}
                      </Button>
                    )}
                  </Row>
                </Stack>
              </Alert>
            )}

            <Panel
              data-testid={InboxItemScreenTestId.Description}
              header={t("detail.description")}
              headerEnd={
                manual ? t("detail.readOnlyManual") : t("detail.readOnly", { source: sourceName })
              }
              padding="200"
              radius="lg"
            >
              {it.description.trim() ? (
                it.discoveredFrom ? (
                  <CodeBlock maxHeight="none" text={it.description} />
                ) : (
                  <Markdown escapeHtml source={it.description} />
                )
              ) : (
                <Typography type="body" variant="secondary">
                  {manual
                    ? t("detail.noDescriptionManual")
                    : t("detail.noDescription", { source: sourceName })}
                </Typography>
              )}
            </Panel>

            {(log.length > 0 || taskId) && (
              <Panel
                data-testid={InboxItemScreenTestId.Log}
                header={t("detail.log.title")}
                headerEnd={
                  taskId ? (
                    <Button intent="ghost" onClick={viewRun} size="sm">
                      {t("detail.viewRun")}
                    </Button>
                  ) : undefined
                }
                padding="200"
                radius="lg"
              >
                <Stack gap="100">
                  {log.map((entry, i) => (
                    <Row align="center" gap="150" key={`${entry.at}-${i}`}>
                      <StatusDot tone={entry.tone} />
                      <Container grow minW0>
                        <Typography type="bodySm" variant={i === 0 ? "primary" : "secondary"}>
                          {entry.text}
                        </Typography>
                      </Container>
                      <Container shrink={false}>
                        <Typography mono type="label">
                          {elapsedLabel(entry.at, now)}
                        </Typography>
                      </Container>
                    </Row>
                  ))}
                </Stack>
              </Panel>
            )}
            {prRef && (
              <Panel
                data-testid={InboxItemScreenTestId.LinkedPr}
                header={t("detail.linkedPr", { n: prRef.number })}
                headerEnd={pr?.repo}
                padding="200"
                radius="lg"
              >
                <Stack gap="100">
                  <Typography type="body" weight="medium">
                    {prRef.title || pr?.title || `#${prRef.number}`}
                  </Typography>
                  {pr && (
                    <Row wrap gap="75">
                      <StatePill
                        label={t(`blocker.${pr.blocker}`)}
                        state={PR_BLOCKER_TONE[pr.blocker]}
                      />
                      <Tag tone="neutral">
                        {t("prs.ci", { symbol: "", state: t(`ci.${pr.ci}`) }).trim()} ·{" "}
                        {t(`review.${pr.review}`)}
                      </Tag>
                    </Row>
                  )}
                  <Row wrap gap="75">
                    <TextLink href={prRef.url} linkComponent={ExternalAnchor}>
                      <Typography type="label" variant="primary">
                        {t("prs.openGithub")} ↗
                      </Typography>
                    </TextLink>
                    {pr && (
                      <TextLink href={prListHref(prRef.url)} linkComponent={NavLink}>
                        <Typography type="label">{t("detail.inList")}</Typography>
                      </TextLink>
                    )}
                  </Row>
                </Stack>
              </Panel>
            )}
          </Stack>

          <Stack gap="150">
            {it.hasRecord && it.level === "task" && (
              <Panel padding="200" radius="lg">
                <Container data-testid={InboxItemScreenTestId.Assignee}>
                  <AssigneeSelect
                    onChange={(assignee) =>
                      updateMutation.mutate({
                        params: { projectId: it.projectId, itemId: it.id },
                        body: { assignee: assignee ?? null },
                      })
                    }
                    value={it.assignee}
                  />
                </Container>
              </Panel>
            )}
            <Panel
              data-testid={InboxItemScreenTestId.Context}
              header={t("detail.context")}
              padding="200"
              radius="lg"
            >
              <Stack data-testid={InboxItemScreenTestId.Meta} gap="100">
                <MetaRow
                  href={`/projects/${it.project.id}`}
                  label={t("detail.meta.project")}
                  testId={InboxItemScreenTestId.MetaProject}
                  value={it.project.name}
                />
                <MetaRow
                  href={company ? `/companies/${company.id}` : undefined}
                  label={t("detail.meta.company")}
                  testId={InboxItemScreenTestId.MetaCompany}
                  value={company?.name ?? t("detail.noCompany")}
                />
                <MetaRow
                  href={team ? `/teams/${team.id}` : undefined}
                  label={t("detail.meta.team")}
                  testId={InboxItemScreenTestId.MetaTeam}
                  value={team?.name ?? t("detail.noTeam")}
                />
              </Stack>
            </Panel>
            {!diskOnly && (
              <Panel
                data-testid={InboxItemScreenTestId.Scope}
                header={t("detail.why")}
                padding="200"
                radius="lg"
              >
                <Row wrap gap="75">
                  {(it.scopeReasons ?? []).map((reason) => (
                    <Tag key={reason}>{t(`scope.${reason}`)}</Tag>
                  ))}
                </Row>
              </Panel>
            )}
          </Stack>
        </Grid>
      </Stack>
    </Container>
  );
}
