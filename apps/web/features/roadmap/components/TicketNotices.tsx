"use client";

import type { RoadmapItem } from "@zibby/contracts";
import { Alert, Stack, TextLink, Typography } from "@zibby/design-system";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";
import { issueHref } from "../../inbox/inbox";
import { requestedClose } from "./TicketActions";

export enum TicketNoticesTestId {
  Root = "ticket-notices",
  Run = "ticket-notices-run",
  Origin = "ticket-notices-origin",
  Recommendation = "ticket-notices-recommendation",
  RequestedChange = "ticket-notices-requested-change",
  Goal = "ticket-notices-goal",
  HeldBy = "ticket-notices-held-by",
  LimitHold = "ticket-notices-limit-hold",
}

export interface TicketNoticesProps {
  item: RoadmapItem;
}

function AppLink(props: ComponentProps<"a">) {
  return <Link {...(props as ComponentProps<typeof Link>)} />;
}

/** Why the gate holds an enqueued ticket, and what an agent wrote about it: that it filed it, what a planner advises and what a
 * failed run asked for. All of it is untrusted text and renders as plain text only. */
export function TicketNotices({ item }: TicketNoticesProps) {
  const t = useTranslations("roadmap.ticket");
  const filed = item.discoveredFrom;
  const advice = item.lifecycle === "triage" ? item.triageRecommendation : undefined;
  const asked = requestedClose(item);
  const td = useTranslations("roadmap.dialog");
  const hold = item.lifecycle === "enqueued" ? item.limitHold : undefined;
  if (!filed && !advice && !asked && !item.goalId && !hold) return null;

  return (
    <Stack data-testid={TicketNoticesTestId.Root} gap="100">
      {hold && (
        <Alert
          data-testid={TicketNoticesTestId.LimitHold}
          severity={hold.reason === "wip" ? "info" : "warn"}
          title={td(`limitHold.${hold.reason}`, {
            used: Math.round((hold.used ?? 0) * 100) / 100,
            cap: hold.cap ?? 0,
          })}
        />
      )}
      {item.goalId && (
        <TextLink
          data-testid={TicketNoticesTestId.Goal}
          href={`/work/goals/${encodeURIComponent(item.goalId)}`}
          linkComponent={AppLink}
        >
          {t("goalOwned")}
        </TextLink>
      )}
      {filed && (
        <Stack wrap align="center" direction="row" gap="100">
          <Typography type="label">{t("filedByAgent")}</Typography>
          <TextLink
            data-testid={TicketNoticesTestId.Run}
            href={`/activity/runs/${encodeURIComponent(filed.runId)}`}
            linkComponent={AppLink}
          >
            {t("filedRun")}
          </TextLink>
          {filed.itemId && (
            <TextLink
              data-testid={TicketNoticesTestId.Origin}
              href={issueHref({ id: filed.itemId, project: { id: item.projectId, name: "" } })}
              linkComponent={AppLink}
            >
              {t("filedOrigin")}
            </TextLink>
          )}
        </Stack>
      )}
      {advice && (
        <Alert
          data-testid={TicketNoticesTestId.Recommendation}
          severity="info"
          title={t(`recommends.${advice.decision}`)}
        >
          <Typography type="bodySm">{advice.reason}</Typography>
          {advice.heldBy && (
            <Typography data-testid={TicketNoticesTestId.HeldBy} type="bodySm">
              {t(`heldBy.${advice.heldBy}`)}
            </Typography>
          )}
        </Alert>
      )}
      {asked && item.requestedChange && (
        <Alert
          data-testid={TicketNoticesTestId.RequestedChange}
          severity="warn"
          title={t(`requested.${asked.resolution}`)}
        >
          <Typography type="bodySm">{item.requestedChange.reason}</Typography>
        </Alert>
      )}
    </Stack>
  );
}
