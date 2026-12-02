"use client";
import { Container, IconTile, Sheet, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { NewTaskForm, type NewTaskPreset } from "./NewTaskForm";

export interface NewTaskSheetProps {
  onClose: () => void;
  /** Pre-fills the form (see {@link NewTaskPreset}). */
  preset?: NewTaskPreset;
}

/**
 * THE new-task UI: the {@link NewTaskForm} in the shell's right-edge `Sheet` (the same one the
 * approval sheet falls back to). Opened by `useNewTask().open(preset)`; mount it directly only to
 * host the same form somewhere else (the workflow "Run" button does).
 */
export function NewTaskSheet({ onClose, preset }: NewTaskSheetProps) {
  const t = useTranslations("tasks");
  const header = (
    <Stack align="center" direction="row" gap="150">
      <IconTile glyph="plus" size="md" />
      <Container grow minW0>
        <Typography mono size="md" type="note" weight="bold">
          {t("dialogTitle")}
        </Typography>
        <Typography size="sm" type="note" variant="secondary">
          {t("dialogSubtitle")}
        </Typography>
      </Container>
    </Stack>
  );
  return (
    <Sheet
      open
      ariaLabel={t("dialogTitle")}
      closeLabel={t("cancel")}
      onClose={onClose}
      title={header}
      width="xl"
    >
      <Container padding={["200", "250"]}>
        <NewTaskForm onClose={onClose} preset={preset} />
      </Container>
    </Sheet>
  );
}
