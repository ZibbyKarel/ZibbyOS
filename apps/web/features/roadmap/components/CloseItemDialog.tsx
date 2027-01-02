"use client";

import type { RoadmapItem, RoadmapResolution } from "@zibby/contracts";
import { Button, Dialog, SelectField, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useCloseRoadmapItemMutation } from "../mutations";
import { useRoadmapItemsQuery } from "../queries";

export enum CloseItemDialogTestId {
  Reason = "close-item-dialog-reason",
  DuplicateOf = "close-item-dialog-duplicate-of",
  Confirm = "close-item-dialog-confirm",
  Error = "close-item-dialog-error",
}

export interface CloseItemDialogProps {
  item: RoadmapItem;
  /** Filled in when the operator confirms what a run asked for. */
  initial?: { resolution: RoadmapResolution; duplicateOf?: string };
  /** `reject`: the confirmation of a triage ticket's Reject; picks the title and confirm label. */
  mode?: "close" | "reject";
  onClose: () => void;
  /** After a successful close, before `onClose`. */
  onClosed?: () => void;
}

/** Close a ticket without doing it: the reason, and for a duplicate the ticket it duplicates. */
export function CloseItemDialog({
  item,
  initial,
  mode = "close",
  onClose,
  onClosed,
}: CloseItemDialogProps) {
  const t = useTranslations("roadmap.closeDialog");
  const tk = useTranslations();
  const closeMut = useCloseRoadmapItemMutation(item.projectId);
  const { data: items = [] } = useRoadmapItemsQuery(item.projectId);
  const [resolution, setResolution] = useState<RoadmapResolution>(initial?.resolution ?? "wont-do");
  const [duplicateOf, setDuplicateOf] = useState(initial?.duplicateOf ?? "");

  const canConfirm = (resolution === "wont-do" || duplicateOf !== "") && !closeMut.isPending;

  function confirm() {
    closeMut.mutate(
      {
        params: { projectId: item.projectId, itemId: item.id },
        body: resolution === "duplicate" ? { resolution, duplicateOf } : { resolution },
      },
      {
        onSuccess: () => {
          onClosed?.();
          onClose();
        },
      },
    );
  }

  // The server's own message for a refused close (409 state, 422 duplicate target).
  const error = (() => {
    if (!closeMut.isError) return null;
    const err = closeMut.error;
    if ("status" in err && (err.status === 409 || err.status === 422)) return err.body.message;
    return t("error");
  })();

  const title = t(mode === "reject" ? "rejectTitle" : "title", { name: item.name });

  return (
    <Dialog
      open
      actions={
        <Stack align="center" direction="row" gap="100" justify="end">
          <Button intent="ghost" onClick={onClose}>
            {tk("common.cancel")}
          </Button>
          <Button
            data-testid={CloseItemDialogTestId.Confirm}
            disabled={!canConfirm}
            loading={closeMut.isPending}
            onClick={confirm}
          >
            {t(mode === "reject" ? "rejectConfirm" : "confirm")}
          </Button>
        </Stack>
      }
      ariaLabel={title}
      closeLabel={tk("common.close")}
      onClose={onClose}
      title={title}
    >
      <Stack gap="200">
        <Stack data-testid={CloseItemDialogTestId.Reason}>
          <SelectField<RoadmapResolution>
            label={t("reason")}
            onValueChange={setResolution}
            options={[
              { value: "wont-do", label: t("wontDo") },
              { value: "duplicate", label: t("duplicate") },
            ]}
            value={resolution}
          />
        </Stack>
        {resolution === "duplicate" && (
          <Stack data-testid={CloseItemDialogTestId.DuplicateOf}>
            <SelectField
              label={t("duplicateOf")}
              onValueChange={setDuplicateOf}
              options={items
                .filter((candidate) => candidate.id !== item.id)
                .map((candidate) => ({ value: candidate.id, label: candidate.name }))}
              placeholder={t("duplicatePlaceholder")}
              value={duplicateOf}
            />
          </Stack>
        )}
        {error && (
          <Typography data-testid={CloseItemDialogTestId.Error} size="sm" tone="bad" type="note">
            {error}
          </Typography>
        )}
      </Stack>
    </Dialog>
  );
}
