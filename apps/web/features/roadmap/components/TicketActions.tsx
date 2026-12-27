"use client";

import type { RoadmapItem, RoadmapItemLifecycle } from "@zibby/contracts";
import { Button, Stack } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useReopenRoadmapItemMutation } from "../mutations";
import { CloseItemDialog } from "./CloseItemDialog";

export enum TicketActionsTestId {
  Close = "ticket-actions-close",
  Reopen = "ticket-actions-reopen",
}

/** The states the gate accepts a close from; `archived` offers Reopen instead. */
const CLOSABLE: readonly RoadmapItemLifecycle[] = ["todo", "failed", "external", "enqueued"];

export interface TicketActionsProps {
  item: RoadmapItem;
}

/** A ticket's top-right actions: Close, or Reopen once it is archived. */
export function TicketActions({ item }: TicketActionsProps) {
  const t = useTranslations("roadmap.ticket");
  const reopenMut = useReopenRoadmapItemMutation(item.projectId);
  const [closing, setClosing] = useState(false);

  if (item.lifecycle !== "archived" && !CLOSABLE.includes(item.lifecycle)) return null;

  return (
    <Stack align="center" direction="row" gap="100" justify="end">
      {item.lifecycle === "archived" ? (
        <Button
          data-testid={TicketActionsTestId.Reopen}
          intent="ghost"
          loading={reopenMut.isPending}
          onClick={() =>
            reopenMut.mutate({
              params: { projectId: item.projectId, itemId: item.id },
              body: {},
            })
          }
          size="sm"
        >
          {t("reopen")}
        </Button>
      ) : (
        <Button
          data-testid={TicketActionsTestId.Close}
          intent="ghost"
          onClick={() => setClosing(true)}
          size="sm"
        >
          {t("close")}
        </Button>
      )}
      {closing && <CloseItemDialog item={item} onClose={() => setClosing(false)} />}
    </Stack>
  );
}
