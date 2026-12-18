"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Dialog, Stack, TextInputField } from "@zibby/design-system";
import { DirectoryPickerField } from "../../web/components/DirectoryPickerField";

export enum CollectorEditDialogTestId {
  Save = "download-collector-dialog-save",
  UseDefault = "download-collector-dialog-default",
  Field = "download-collector-dialog-field",
}

export interface CollectorEditDialogProps {
  /** `name` renames a package; `destination` picks a folder (`null` = back to the default). */
  kind: "name" | "destination";
  initial: string;
  /** A link inside a package: clearing its own folder falls back to the package's, not the default. */
  inPackage?: boolean;
  busy: boolean;
  onSave: (value: string | null) => void;
  onClose: () => void;
}

/** The small dialog behind the ⋯ "Přejmenovat" and "Změnit cíl stahování" actions. */
export function CollectorEditDialog({
  kind,
  initial,
  inPackage = false,
  busy,
  onSave,
  onClose,
}: CollectorEditDialogProps) {
  const t = useTranslations("downloads.collector");
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();
  return (
    <Dialog
      open
      actions={
        <Stack direction="row" gap="100">
          {kind === "destination" ? (
            <Button
              data-testid={CollectorEditDialogTestId.UseDefault}
              disabled={busy}
              intent="ghost"
              onClick={() => onSave(null)}
            >
              {t(inPackage ? "usePackageFolder" : "useDefault")}
            </Button>
          ) : null}
          <Button intent="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            data-testid={CollectorEditDialogTestId.Save}
            disabled={busy || trimmed === ""}
            intent="primary"
            loading={busy}
            onClick={() => onSave(trimmed)}
          >
            {t("save")}
          </Button>
        </Stack>
      }
      closeLabel={t("cancel")}
      onClose={onClose}
      title={kind === "name" ? t("renameTitle") : t("changeDestination")}
      width="sm"
    >
      {kind === "name" ? (
        <TextInputField
          autoFocus
          data-testid={CollectorEditDialogTestId.Field}
          label={t("name")}
          maxLength={200}
          onChange={(e) => setValue(e.target.value)}
          value={value}
        />
      ) : (
        <DirectoryPickerField
          data-testid={CollectorEditDialogTestId.Field}
          label={t("destination")}
          onChange={setValue}
          placeholder={t(inPackage ? "packageDestination" : "defaultDestination")}
          value={value}
        />
      )}
    </Dialog>
  );
}
