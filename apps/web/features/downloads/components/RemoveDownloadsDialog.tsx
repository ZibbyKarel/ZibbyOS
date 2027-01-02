"use client";

import { useTranslations } from "next-intl";
import { Button, Dialog, Stack, Typography } from "@zibby/design-system";

export enum RemoveDownloadsDialogTestId {
  Links = "download-remove-links",
  Files = "download-remove-files",
}

export interface RemoveDownloadsDialogProps {
  /** How many downloads the removal applies to. */
  count: number;
  busy: boolean;
  onRemove: (deleteFiles: boolean) => void;
  onClose: () => void;
}

/** Ask whether removing downloads from the history also deletes their files. */
export function RemoveDownloadsDialog({
  count,
  busy,
  onRemove,
  onClose,
}: RemoveDownloadsDialogProps) {
  const t = useTranslations("downloads");
  return (
    <Dialog
      open
      actions={
        <Stack wrap direction="row" gap="100">
          <Button
            data-testid={RemoveDownloadsDialogTestId.Links}
            disabled={busy}
            intent="primary"
            onClick={() => onRemove(false)}
          >
            {t("page.removeLinksOnly")}
          </Button>
          <Button
            data-testid={RemoveDownloadsDialogTestId.Files}
            disabled={busy}
            intent="secondary"
            onClick={() => onRemove(true)}
          >
            {t("page.removeWithFiles")}
          </Button>
        </Stack>
      }
      closeLabel={t("links.cancel")}
      onClose={onClose}
      title={t("page.removeTitle", { count })}
    >
      <Typography size="sm" type="note" variant="tertiary">
        {t("page.removeHint")}
      </Typography>
    </Dialog>
  );
}
