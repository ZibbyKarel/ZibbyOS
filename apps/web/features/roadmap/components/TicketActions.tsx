"use client";

import type { RoadmapItem, RoadmapItemLifecycle } from "@zibby/contracts";
import { Button, Chip, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useAcceptRoadmapItemMutation, useReopenRoadmapItemMutation } from "../mutations";
import { CloseItemDialog } from "./CloseItemDialog";

export enum TicketActionsTestId {
  Close = "ticket-actions-close",
  Reopen = "ticket-actions-reopen",
  Accept = "ticket-actions-accept",
  Reject = "ticket-actions-reject",
  Confirm = "ticket-actions-confirm",
  Recommendation = "ticket-actions-recommendation",
  Error = "ticket-actions-error",
}

/** The states Close is offered in; `triage` has Reject (same dialog), `archived` offers Reopen. */
const CLOSABLE: readonly RoadmapItemLifecycle[] = ["todo", "failed", "external", "enqueued"];

export interface TicketActionsProps {
  item: RoadmapItem;
}

/** What a failed run asked for, when closing the ticket is how to grant it. */
export function requestedClose(item: RoadmapItem) {
  const asked = item.lifecycle === "failed" ? item.requestedChange : undefined;
  if (!asked || asked.change === "done") return undefined;
  return { resolution: asked.change, duplicateOf: asked.duplicateOf };
}

/** A ticket's actions: Accept or Reject in triage, else Close, or Reopen once archived. */
export function TicketActions({ item }: TicketActionsProps) {
  const t = useTranslations("roadmap.ticket");
  const reopenMut = useReopenRoadmapItemMutation(item.projectId);
  const acceptMut = useAcceptRoadmapItemMutation(item.projectId);
  const [closing, setClosing] = useState<"manual" | "requested" | "reject">();
  // Focus hand-over for a reject, and whether it went through. It has to run after the dialog
  // closed: the dialog gives the focus back to the Reject button, which is about to go away.
  const handOver = useRef<() => void>(undefined);
  const rejected = useRef(false);
  useEffect(() => {
    if (closing || !rejected.current) return;
    rejected.current = false;
    handOver.current?.();
  }, [closing]);
  const triage = item.lifecycle === "triage";
  const archived = item.lifecycle === "archived";
  const asked = requestedClose(item);

  if (!triage && !archived && !CLOSABLE.includes(item.lifecycle)) return null;

  const params = { projectId: item.projectId, itemId: item.id };
  // The board card hosts these too, so no click travels further.
  const click = (action: (button: HTMLElement) => void) => (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    action(e.currentTarget);
  };

  // These actions remove the button that had the focus: hand it to what stays around.
  const keepFocus = (button: HTMLElement) => {
    const home = button.closest<HTMLElement>("[role=dialog], [role=region], main");
    return {
      onSuccess: () => {
        const active = document.activeElement;
        if (active === document.body || active === button) home?.focus();
      },
    };
  };

  return (
    <Stack wrap align="center" direction="row" gap="100" justify="end">
      {triage ? (
        <>
          {item.triageRecommendation && (
            <Chip data-testid={TicketActionsTestId.Recommendation} tone="run">
              {t(`recommends.${item.triageRecommendation.decision}`)}
            </Chip>
          )}
          <Button
            data-testid={TicketActionsTestId.Accept}
            loading={acceptMut.isPending}
            onClick={click((button) => acceptMut.mutate({ params, body: {} }, keepFocus(button)))}
            size="sm"
          >
            {t("accept")}
          </Button>
          <Button
            data-testid={TicketActionsTestId.Reject}
            intent="ghost"
            // Not through `click`: a ref may only be written from the handler itself.
            onClick={(e) => {
              e.stopPropagation();
              handOver.current = keepFocus(e.currentTarget).onSuccess;
              setClosing("reject");
            }}
            size="sm"
          >
            {t("reject")}
          </Button>
          {acceptMut.isError && (
            <Typography data-testid={TicketActionsTestId.Error} size="sm" tone="bad" type="note">
              {t("error")}
            </Typography>
          )}
        </>
      ) : archived ? (
        <Button
          data-testid={TicketActionsTestId.Reopen}
          intent="ghost"
          loading={reopenMut.isPending}
          onClick={click((button) => reopenMut.mutate({ params, body: {} }, keepFocus(button)))}
          size="sm"
        >
          {t("reopen")}
        </Button>
      ) : (
        <>
          {asked && (
            <Button
              data-testid={TicketActionsTestId.Confirm}
              onClick={click(() => setClosing("requested"))}
              size="sm"
            >
              {t("confirmRequested")}
            </Button>
          )}
          <Button
            data-testid={TicketActionsTestId.Close}
            intent="ghost"
            onClick={click(() => setClosing("manual"))}
            size="sm"
          >
            {t("close")}
          </Button>
        </>
      )}
      {closing && (
        <CloseItemDialog
          initial={closing === "requested" ? asked : undefined}
          item={item}
          mode={closing === "reject" ? "reject" : "close"}
          onClose={() => setClosing(undefined)}
          onClosed={() => {
            rejected.current = closing === "reject";
          }}
        />
      )}
    </Stack>
  );
}
