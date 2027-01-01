"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Dialog, Stack, Typography } from "@zibby/design-system";
import { DirectoryPickerField } from "../../web/components/DirectoryPickerField";

export enum ChangeDestinationDialogTestId {
  Field = "download-destination-field",
  Save = "download-destination-save",
}

export interface ChangeDestinationDialogProps {
  /** How many files the change applies to. */
  count: number;
  busy: boolean;
  onSave: (folder: string) => void;
  onClose: () => void;
}

/** Pick the new folder of the picked downloads. */
export function ChangeDestinationDialog({
  count,
  busy,
  onSave,
  onClose,
}: ChangeDestinationDialogProps) {
  const t = useTranslations("downloads");
  const [folder, setFolder] = useState("");
  return (
    <Dialog
      open
      actions={
        <Stack direction="row" gap="100">
          <Button intent="ghost" onClick={onClose}>
            {t("links.cancel")}
          </Button>
          <Button
            data-testid={ChangeDestinationDialogTestId.Save}
            disabled={folder.trim() === ""}
            intent="primary"
            loading={busy}
            onClick={() => onSave(folder.trim())}
          >
            {t("page.changeDestination")}
          </Button>
        </Stack>
      }
      closeLabel={t("links.cancel")}
      onClose={onClose}
      title={t("page.changeDestinationTitle", { count })}
    >
      <Stack direction="col" gap="125">
        <DirectoryPickerField
          data-testid={ChangeDestinationDialogTestId.Field}
          label={t("proposal.destination")}
          onChange={setFolder}
          value={folder}
        />
        <Typography size="sm" type="note" variant="tertiary">
          {t("page.destinationHint")}
        </Typography>
      </Stack>
    </Dialog>
  );
}
