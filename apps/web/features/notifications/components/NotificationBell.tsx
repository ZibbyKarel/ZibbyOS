"use client";

import { useState } from "react";
import {
  Button,
  Container,
  EmptyState,
  HeaderIconButton,
  Icon,
  NoticeRow,
  Sheet,
  Stack,
  StatusDot,
  type SubNavLinkComponent,
  TextLink,
  Typography,
} from "@zibby/design-system";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { formatWaited } from "../../approvals/approval";
import { useIsPhone } from "../../../hooks/useIsPhone";
import { useNow } from "../../../hooks/useNow";
import { expiringTokens } from "../../integrations/connectionsModel";
import { accountHref } from "../../integrations/accountHref";
import { useIntegrationsQuery } from "../../integrations";
import { formatWhen } from "../../project-health/formatWhen";
import { apiErrorMessage } from "../../../state/apiErrorMessage";
import { useAnalyzeProjectHealthMutation } from "../../project-health/mutations";
import { useProjectHealthQuery } from "../../project-health/queries";
import { useProjectsQuery } from "../../projects/queries";
import { useMarkNotificationsReadMutation } from "../mutations";
import { useNotificationsQuery } from "../queries";

export enum NotificationBellTestId {
  Trigger = "notification-bell-trigger",
  Item = "notification-bell-item",
  MarkRead = "notification-bell-mark-read",
  MarkAllRead = "notification-bell-mark-all-read",
  HealthItem = "notification-bell-health-item",
  HealthAnalyze = "notification-bell-health-analyze",
  HealthLink = "notification-bell-health-link",
  HealthTaskLink = "notification-bell-health-task-link",
  TokenItem = "notification-bell-token-item",
}

/** The search param that opens the bell's sheet — so any link (e.g. an error Zibby) can open it. */
export const NOTIFICATIONS_PARAM = "notifications";

/**
 * The header bell: unread failed runs, each linking to its run detail with its
 * own "mark read", plus down projects (state, not events: no mark-read, they
 * clear on recovery) with an inline Analyze, plus "mark all read". Reading a failure is what clears a
 * department's (and Zibby's) error state. Integration tokens near (or past) expiry sit in their own group,
 * cannot be marked read, and link to that integration so the token can be replaced. Rows are
 * grouped by what the operator must do, in severity order: unreachable projects, tokens, failed runs.
 */
export function NotificationBell() {
  const t = useTranslations("notifications");
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: items = [] } = useNotificationsQuery();
  const { data: healthStatuses = [] } = useProjectHealthQuery();
  const { data: projects = [] } = useProjectsQuery();
  const phone = useIsPhone();
  const analyze = useAnalyzeProjectHealthMutation();
  // Per-row Analyze feedback, keyed by project: the started task or the last failure.
  const [feedback, setFeedback] = useState<Record<string, { taskId?: string; error?: string }>>({});
  const analyzeProject = (projectId: string) => {
    setFeedback((f) => ({ ...f, [projectId]: {} }));
    analyze.mutate(
      { params: { projectId }, body: {} },
      {
        onSuccess: (res) =>
          setFeedback((f) => ({ ...f, [projectId]: { taskId: res.body.taskId } })),
        onError: (error) =>
          setFeedback((f) => ({
            ...f,
            [projectId]: { error: apiErrorMessage(error) ?? t("healthActionFailed") },
          })),
      },
    );
  };
  const downProjects = healthStatuses.filter((s) => s.state === "down");
  const now = useNow(60_000);
  const { data: integrations = [] } = useIntegrationsQuery();
  const tokens = expiringTokens(integrations, now);
  const total = items.length + downProjects.length + tokens.length;
  const markRead = useMarkNotificationsReadMutation();
  const open = searchParams.has(NOTIFICATIONS_PARAM);

  const setOpen = (next: boolean) => {
    const params = new URLSearchParams(searchParams);
    if (next) params.set(NOTIFICATIONS_PARAM, "open");
    else params.delete(NOTIFICATIONS_PARAM);
    const qs = params.toString();
    router.push((qs ? `${pathname}?${qs}` : pathname) as Route);
  };

  return (
    <>
      <HeaderIconButton
        aria-label={t("bellLabel", { count: total })}
        badge={total > 0 ? total : undefined}
        badgeTone="attention"
        data-testid={NotificationBellTestId.Trigger}
        onClick={() => setOpen(true)}
      >
        <Icon name="bell" size="md" />
      </HeaderIconButton>
      <Sheet
        footer={
          <Button
            block
            data-testid={NotificationBellTestId.MarkAllRead}
            disabled={items.length === 0}
            icon="check"
            intent="primary"
            loading={markRead.isPending}
            onClick={() => markRead.mutate({ body: {} })}
          >
            {t("markAllRead")}
          </Button>
        }
        headerActions={
          items.length > 0 ? (
            <Typography type="label" variant="secondary">
              {t("unread", { count: items.length })}
            </Typography>
          ) : undefined
        }
        onClose={() => setOpen(false)}
        open={open}
        side={phone ? "bottom" : "right"}
        title={t("title")}
      >
        {total === 0 ? (
          <EmptyState body={t("empty")} icon="check" title={t("emptyTitle")} tone="ok" />
        ) : (
          <Stack gap="0">
            {downProjects.length > 0 && (
              <GroupHeader count={downProjects.length} label={t("groupProjects")} tone="error" />
            )}
            {downProjects.map((s) => {
              const name = projects.find((p) => p.id === s.projectId)?.name ?? s.projectId;
              const fb = feedback[s.projectId];
              const taskId = s.analysisTaskId ?? fb?.taskId;
              const rowAnalyzing =
                analyze.isPending && analyze.variables?.params.projectId === s.projectId;
              return (
                <NoticeRow
                  metaError
                  actions={
                    <>
                      <Button
                        data-testid={NotificationBellTestId.HealthAnalyze}
                        disabled={rowAnalyzing}
                        icon="search"
                        intent="ghost"
                        onClick={() => analyzeProject(s.projectId)}
                        size="sm"
                      >
                        {taskId ? t("healthAnalyzeAgain") : t("healthAnalyze")}
                      </Button>
                      {taskId && (
                        <Stack align="center" direction="row" gap="75">
                          <StatusDot pulse tone="working" />
                          <TextLink
                            data-testid={NotificationBellTestId.HealthTaskLink}
                            href={`/work/tasks/${taskId}` as Route}
                            linkComponent={Link as SubNavLinkComponent}
                          >
                            {t("healthAnalysisStarted")}
                          </TextLink>
                        </Stack>
                      )}
                    </>
                  }
                  data-testid={NotificationBellTestId.HealthItem}
                  icon="server"
                  key={s.projectId}
                  meta={fb?.error ? <span role="alert">{fb.error}</span> : undefined}
                  title={
                    <Link
                      data-testid={NotificationBellTestId.HealthLink}
                      href={`/projects/${s.projectId}` as Route}
                    >
                      {t("healthDown", { name, since: formatWhen(s.sinceAt) })}
                    </Link>
                  }
                  tone={taskId ? "run" : "bad"}
                />
              );
            })}
            {tokens.length > 0 && (
              <GroupHeader count={tokens.length} label={t("groupTokens")} tone="wait" />
            )}
            {tokens.map(({ integration, daysLeft, expired }) => {
              const name = integration.name ?? integration.id;
              return (
                <Link
                  data-testid={NotificationBellTestId.TokenItem}
                  href={accountHref(integration)}
                  key={integration.id}
                >
                  <NoticeRow
                    icon="lock"
                    meta={t("tokenAction")}
                    title={
                      expired
                        ? t("tokenExpired", { name })
                        : t("tokenExpiring", { name, days: daysLeft })
                    }
                    tone={expired ? "bad" : "warn"}
                  />
                </Link>
              );
            })}
            {items.length > 0 && (
              <GroupHeader count={items.length} label={t("groupRuns")} tone="error" />
            )}
            {items.map((n) => (
              <NoticeRow
                data-testid={NotificationBellTestId.Item}
                icon="warn"
                key={n.runId}
                meta={[n.department, formatWaited(n.failedAt)].filter(Boolean).join(" · ")}
                title={<Link href={`/activity/runs/${n.runId}` as Route}>{n.title}</Link>}
                tone="bad"
                trailing={
                  <Button
                    aria-label={t("markRead")}
                    data-testid={NotificationBellTestId.MarkRead}
                    disabled={markRead.isPending}
                    icon="check"
                    intent="ghost"
                    onClick={() => markRead.mutate({ body: { runIds: [n.runId] } })}
                    size="sm"
                  />
                }
              />
            ))}
          </Stack>
        )}
      </Sheet>
    </>
  );
}

/** Sentence-case group header: state dot + label + mono count. */
function GroupHeader({
  label,
  count,
  tone,
}: {
  label: string;
  count: number;
  tone: "error" | "wait";
}) {
  return (
    <Container padding={["150", "250", "50", "250"]}>
      <Stack align="center" direction="row" gap="100">
        <StatusDot tone={tone} />
        <Typography type="label" variant="secondary">
          {label}
        </Typography>
        <Typography mono type="micro" variant="tertiary">
          {count}
        </Typography>
      </Stack>
    </Container>
  );
}
