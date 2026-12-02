"use client";
import { Container, IconTile, Sheet, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { AutomationRunForm } from "../../automations/components/AutomationRunForm";
import { NewTaskForm, type NewTaskPreset } from "./NewTaskForm";

export interface NewTaskSheetProps {
  onClose: () => void;
  /** Pre-fills the form (see {@link NewTaskPreset}). */
  preset?: NewTaskPreset;
}

/** The sheet's content (the form, or the automation prompt form) — also hosted by the chat overlay's side panel. */
export function NewTaskSheetBody({
  onClose,
  preset,
  onDraftChange,
}: NewTaskSheetProps & { onDraftChange?: (text: string) => void }) {
  return preset?.automation ? (
    <AutomationRunForm automationId={preset.automation.id} onClose={onClose} />
  ) : (
    <NewTaskForm onClose={onClose} onDraftChange={onDraftChange} preset={preset} />
  );
}

/**
 * THE new-task UI: the {@link NewTaskForm} in the shell's right-edge `Sheet` (the same one the
 * approval sheet falls back to). Opened by `useNewTask().open(preset)`; mount it directly only to
 * host the same form somewhere else (the workflow "Run" button does).
 */
export function NewTaskSheet({ onClose, preset }: NewTaskSheetProps) {
  const t = useTranslations("tasks");
  const tAuto = useTranslations("automations");
  const automation = preset?.automation;
  const header = (
    <Stack align="center" direction="row" gap="150">
      <IconTile glyph="plus" size="md" />
      <Container grow minW0>
        <Typography mono size="md" type="note" weight="bold">
          {automation ? tAuto("runDialogTitle") : t("dialogTitle")}
        </Typography>
        <Typography size="sm" type="note" variant="secondary">
          {automation ? automation.name : t("dialogSubtitle")}
        </Typography>
      </Container>
    </Stack>
  );
  return (
    <Sheet
      open
      ariaLabel={automation ? tAuto("runDialogTitle") : t("dialogTitle")}
      closeLabel={t("cancel")}
      onClose={onClose}
      title={header}
      width="xl"
    >
      <Container padding={["200", "250"]}>
        <NewTaskSheetBody onClose={onClose} preset={preset} />
      </Container>
    </Sheet>
  );
}
