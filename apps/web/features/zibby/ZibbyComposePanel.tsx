"use client";

import { useEffect, useRef } from "react";
import { Button, Container, Stack, Typography } from "@zibby/design-system";
import { useTranslations } from "next-intl";
import { chatSelection } from "../chat/chatDetail";
import { type OpenCompose, useChat } from "../chat/ChatContext";
import { NewGoalBody } from "../goals/components/NewGoalSheet";
import { NotePanel } from "../knowledge/components/NoteDock";
import { type NewTaskPreset, NewTaskSheetBody, TaskRunOpenerContext } from "../tasks";

export enum ZibbyComposePanelTestId {
  Root = "zibby-compose-panel",
  Expand = "zibby-compose-panel-expand",
}

// The task brief survives a panel close (X / Esc); only a submit or the form's own Cancel drops it.
let taskDraft = "";

// An explicit preset (issue / text / TODO / automation / context) always wins over a stale draft.
function withDraft(preset: NewTaskPreset | undefined): NewTaskPreset | undefined {
  const explicit =
    preset?.text || preset?.issue || preset?.todo || preset?.automation || preset?.context;
  return explicit || !taskDraft ? preset : { ...preset, text: taskDraft };
}

export interface ZibbyComposePanelProps {
  compose: OpenCompose;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
}

/**
 * The new-task form (the very one the right-edge sheet hosts) or the note editor, docked in the
 * chat overlay's side slot. A created run opens in the same slot (the detail panel) instead of
 * routing away behind the overlay.
 */
export function ZibbyComposePanel({
  compose,
  full,
  onToggleFull,
  onClose,
}: ZibbyComposePanelProps) {
  const t = useTranslations("zibby.detail");
  const tTasks = useTranslations("tasks");
  const tShell = useTranslations("shell");
  const { openDetail } = useChat();
  const root = useRef<HTMLDivElement>(null);
  // Focus moves into the first field on open and returns to where it was on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    root.current?.querySelector<HTMLElement>("textarea, input, [contenteditable='true']")?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const tGoals = useTranslations("goals");
  const title =
    compose.kind === "note"
      ? tShell("newNote")
      : compose.kind === "goal"
        ? tGoals("form.createTitle")
        : tTasks("dialogTitle");
  return (
    <Container
      aria-label={title}
      data-testid={ZibbyComposePanelTestId.Root}
      height="100%"
      ref={root}
      role="region"
    >
      <Stack fill direction="col" gap="0">
        <Container padding={["75", "100"]}>
          <Stack align="center" direction="row" justify="between">
            <Typography mono size="md" type="note" weight="bold">
              {title}
            </Typography>
            <Stack align="center" direction="row" gap="50">
              <Button
                aria-label={full ? t("backToChat") : t("full")}
                data-testid={ZibbyComposePanelTestId.Expand}
                icon={full ? "arrow" : "expand"}
                intent="ghost"
                onClick={onToggleFull}
                size="sm"
                title={full ? t("backToChat") : t("full")}
              />
              <Button
                aria-label={tTasks("cancel")}
                icon="x"
                intent="ghost"
                onClick={onClose}
                size="sm"
                title={tTasks("cancel")}
              />
            </Stack>
          </Stack>
        </Container>
        <Container grow minHeight="0" overflow="auto" padding={["100", "150"]}>
          {compose.kind === "note" ? (
            <NotePanel onClose={onClose} />
          ) : compose.kind === "goal" ? (
            <NewGoalBody onClose={onClose} />
          ) : (
            <TaskRunOpenerContext
              value={(runRef) => {
                // The brief was submitted: the next form must not come back pre-filled with it.
                taskDraft = "";
                openDetail(chatSelection("run", runRef));
              }}
            >
              <NewTaskSheetBody
                onClose={() => {
                  taskDraft = "";
                  onClose();
                }}
                onDraftChange={(text) => {
                  taskDraft = text;
                }}
                preset={withDraft(compose.preset)}
              />
            </TaskRunOpenerContext>
          )}
        </Container>
      </Stack>
    </Container>
  );
}
