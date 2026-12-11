"use client";

import { Button, Dialog, HoldButton, type IconName, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";

export interface ConfirmDeleteDialogProps {
  /** Question headline, e.g. "Smazat agenta?". */
  title: string;
  /** Consequence sentence, e.g. "Opravdu smazat …? Tuto akci nelze vrátit.". */
  body: string;
  /** The danger action's label (callers pass their catalog's delete string). */
  confirmLabel: string;
  cancelLabel: string;
  /**
   * Danger-button glyph; sections historically use "trash" or "x". The default "trash" marks
   * a real delete — the confirm is then hold-to-confirm; any other glyph (stop / link / x
   * for non-delete confirmations) keeps the plain danger button.
   */
  icon?: IconName;
  /** Disables double-fire while the delete mutation runs. */
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The one confirm-delete dialog (NC1) — grammar: heavy deletes (children, files or
 * history that cannot come back) hold to confirm here; light registry-row deletes use
 * `useUndoableDelete` instead (no dialog, deferred commit with Undo). Extracted from the 8 byte-identical copies the N4 detail pages grew
 * (agents, skills, commands, hooks, mcp, automations, integrations, projects):
 * a small Dialog with a ghost Cancel and a hold-to-confirm Confirm, closing = cancelling.
 */
export function ConfirmDeleteDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  icon = "trash",
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmDeleteDialogProps) {
  const t = useTranslations("common");
  return (
    <Dialog
      open
      actions={
        <>
          <Button intent="ghost" onClick={onCancel}>
            {cancelLabel}
          </Button>
          {icon === "trash" ? (
            <HoldButton
              armedLabel={t("holdArmed")}
              disabled={pending}
              doneLabel={confirmLabel}
              label={confirmLabel}
              onConfirm={onConfirm}
            />
          ) : (
            <Button icon={icon} intent="danger" loading={pending} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          )}
        </>
      }
      onClose={onCancel}
      title={title}
      width="sm"
    >
      <Typography size="base" type="note" variant="secondary">
        {body}
      </Typography>
    </Dialog>
  );
}
